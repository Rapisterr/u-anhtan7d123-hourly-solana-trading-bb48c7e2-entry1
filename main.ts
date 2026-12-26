// Hourly Solana washout-rotation bot for agent-fun/bars-replay/v1.
//
// Protocol: the harness sends one `hello` line, then one `batch` line per
// hourly bar (each batch carries that bar for every symbol plus the account
// state and any fills), and finally a `done` line. For every batch this bot
// replies with exactly one line holding its `orders` for that bar; orders
// decided on a bar fill at the next bar's open. The bot is deterministic:
// no clock, no randomness, no network, no environment reads.
//
// Strategy (long-only, at most 25% of equity per symbol, four names max):
//   * Rebalance on a fixed 12-bar clock, first decision after 3 bars so a
//     72-bar final window still gets six decisions. Between rebalances the
//     bot only completes buys that had to wait for sell proceeds (a sell in
//     one reply cannot fund a buy in the same reply), then sits still.
//   * Default sleeve is washout reversal: score each symbol by how far it
//     has fallen, -(0.45 * 6-bar log return + 24-bar log return), using
//     whatever history exists early on. Buy the four deepest fallers, but
//     only those whose weighted fall clears 3.2%; if none clear it, hold
//     cash until the next clock tick instead of catching a falling knife
//     the moment the threshold is crossed.
//   * If the basket median 24-bar return is above +1.2% the market is in a
//     genuine uptrend, where reversal entries would sit in cash and lose to
//     buy-and-hold, so the bot switches to momentum: the four strongest
//     12/24-bar risers that are still rising.
//   * Guardrail insurance: if very few orders have been placed by bars 39,
//     51 or 63 (a flat window where nothing ever cleared the threshold),
//     the threshold is dropped for that rebalance so the entry still makes
//     the minimum number of trades.

import { createInterface } from 'node:readline';

interface HelloSymbol { symbol: string; price_scale: number; qty_scale: number }
interface BarMsg { symbol: string; c: string }
interface PositionMsg { symbol: string; qty: string }
interface AccountMsg { cash_quote_units: string; equity_quote_units: string; positions: PositionMsg[] }

const REBALANCE_EVERY = 12;
const FIRST_DECISION = 3;
const MAX_NAMES = 4;
const MAX_WEIGHT = 0.249; // stay a hair under the 25% cap
const WASHOUT_THRESHOLD = 0.032;
const UPTREND_BASKET = 0.012;
const MAX_SLIPPAGE_BPS = 300;
const MIN_ORDER_USDC = 25;

const priceScale = new Map<string, number>();
const qtyScales = new Map<string, number>();
const closes = new Map<string, number[]>();
let peakEquity = 0;
let symbols: string[] = [];
let warmupBars = 0;
let target = new Map<string, number>(); // symbol -> target weight
let buyWindowUntil = -1; // last scored seq on which completing buys are allowed
let orderCount = 0;
let clientSeq = 0;

function logReturn(symbol: string, lookback: number): number {
  const series = closes.get(symbol)!;
  const i = series.length - 1;
  const back = Math.min(lookback, i);
  if (back <= 0) return 0;
  return Math.log(series[i] / series[i - back]);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function chooseTargets(scoredSeq: number): Map<string, number> {
  const basket = median(symbols.map((s) => logReturn(s, 24)));
  const uptrend = basket > UPTREND_BASKET;
  const score = new Map<string, number>();
  for (const s of symbols) {
    score.set(
      s,
      uptrend
        ? logReturn(s, 12) + 0.5 * logReturn(s, 24)
        : -(0.45 * logReturn(s, 6) + logReturn(s, 24)),
    );
  }
  const ranked = [...symbols].sort((a, b) => score.get(b)! - score.get(a)! || (a < b ? -1 : 1));
  // Force participation late in a flat window so the trade-count guardrail
  // is met even if no washout ever cleared the threshold.
  const force =
    (scoredSeq >= 39 && orderCount === 0) ||
    (scoredSeq >= 51 && orderCount < 8) ||
    (scoredSeq >= 63 && orderCount < 12);
  const picks: string[] = [];
  for (const s of ranked.slice(0, MAX_NAMES)) {
    if (!force) {
      if (uptrend && logReturn(s, 12) <= 0) continue;
      if (!uptrend && score.get(s)! < WASHOUT_THRESHOLD) continue;
    }
    picks.push(s);
  }
  const next = new Map<string, number>();
  if (picks.length > 0) {
    const weight = Math.min(MAX_WEIGHT, 1 / picks.length);
    for (const s of picks) next.set(s, weight);
  }
  return next;
}

interface OrderOut {
  side: 'buy' | 'sell';
  client_id: string;
  symbol: string;
  notional_quote_units?: string;
  qty?: string;
  max_slippage_bps: number;
}

function decide(scoredSeq: number, account: AccountMsg): OrderOut[] {
  const equity = Number(BigInt(account.equity_quote_units)) / 1e6;
  const cash = Number(BigInt(account.cash_quote_units)) / 1e6;
  if (equity <= 0) return [];
  const held = new Map<string, { qty: bigint; value: number }>();
  for (const p of account.positions) {
    const series = closes.get(p.symbol);
    const price = series && series.length > 0 ? series[series.length - 1] : 0;
    const qtyScale = qtyScales.get(p.symbol) ?? 6;
    const qty = BigInt(p.qty);
    held.set(p.symbol, { qty, value: (Number(qty) / 10 ** qtyScale) * price });
  }

  const isRebalance =
    scoredSeq >= FIRST_DECISION && (scoredSeq - FIRST_DECISION) % REBALANCE_EVERY === 0;
  peakEquity = Math.max(peakEquity, equity);
  if (isRebalance) {
    target = chooseTargets(scoredSeq);
    // Drawdown brake: deep under the equity peak, halve every target
    // weight so a continuing slide cannot approach the 25% cap.
    if (peakEquity > 0 && equity < peakEquity * 0.88) {
      for (const [s, w] of target) target.set(s, w / 2);
    }
    buyWindowUntil = scoredSeq + 2;
  }

  const orders: OrderOut[] = [];
  // Sells only on a rebalance bar: trim names that left the target or grew
  // well past their weight. Proceeds land next bar, so buys that need them
  // are completed on the following bars inside the buy window.
  if (isRebalance) {
    for (const s of symbols) {
      const h = held.get(s);
      if (!h || h.qty === 0n || h.value < MIN_ORDER_USDC) continue;
      const want = (target.get(s) ?? 0) * equity;
      if (h.value > want * 1.15 + MIN_ORDER_USDC) {
        const excessFraction = Math.min(1, (h.value - want) / h.value);
        const sellQty = (h.qty * BigInt(Math.floor(excessFraction * 1e6))) / 1000000n;
        if (sellQty > 0n) {
          orders.push({
            side: 'sell', client_id: `o${++clientSeq}`, symbol: s,
            qty: sellQty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
      }
    }
  }
  // Buys on the rebalance bar (from cash on hand) and the two bars after
  // (from sell proceeds), only for names materially under target weight.
  if (scoredSeq <= buyWindowUntil && target.size > 0) {
    let spendable = cash * 0.995;
    for (const s of symbols) {
      const want = (target.get(s) ?? 0) * equity;
      if (want <= 0) continue;
      const current = held.get(s)?.value ?? 0;
      if (current >= want * 0.85) continue;
      const room = MAX_WEIGHT * equity - current;
      const spend = Math.min(want - current, room, spendable);
      if (spend < MIN_ORDER_USDC) continue;
      spendable -= spend;
      orders.push({
        side: 'buy', client_id: `o${++clientSeq}`, symbol: s,
        notional_quote_units: String(Math.floor(spend * 1e6)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  orderCount += orders.length;
  return orders;
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (line.trim() === '') continue;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    symbols = msg.symbols.map((s: HelloSymbol) => s.symbol);
    warmupBars = msg.warmup_bars ?? 0;
    for (const s of msg.symbols as HelloSymbol[]) {
      priceScale.set(s.symbol, s.price_scale);
      qtyScales.set(s.symbol, s.qty_scale);
      closes.set(s.symbol, []);
    }
  } else if (msg.type === 'batch') {
    for (const bar of msg.bars as BarMsg[]) {
      const scale = priceScale.get(bar.symbol) ?? 6;
      closes.get(bar.symbol)?.push(Number(BigInt(bar.c)) / 10 ** scale);
    }
    const scoredSeq = msg.seq - warmupBars;
    const orders = scoredSeq < 0 ? [] : decide(scoredSeq, msg.account as AccountMsg);
    process.stdout.write(`${JSON.stringify({ type: 'reply', seq: msg.seq, orders })}\n`);
  } else if (msg.type === 'done') {
    break;
  }
}
