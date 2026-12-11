// Peak-dip reversion scalper for the pump.fun 6h paper sprint.
//
// Idea, in plain words: most fresh pump.fun coins spike hard in their first
// minutes and then fall back a long way before they do anything else. Buying
// the spike itself loses money (the price gaps down through tight stops), so
// this bot does the opposite: it waits for a real run-up, waits for a deep
// retrace off the peak, and only then buys a small probe — and only when the
// latest trade was a buy, so it buys the turn, not the falling knife. Each
// coin can be traded up to three separate legs, because the winners in this
// replay are the coins that keep moving, not one-shot trades. Exits are
// mechanical: a take-profit on a bounce, a trailing stop once a leg is
// ahead, a wide stop-loss that survives the usual dip, and a stale timeout.
//
// Everything is decided from replayed events only: no clock, no
// environment, no randomness, so two runs agree byte for byte.

import {
  runBot,
  LAMPORTS_PER_SOL,
  type Batch,
  type BotState,
  type Fill,
  type OrderInput,
} from "./vendor/makefun-bot.ts";

// ------------------------------------------------------------------ tuning

const STAKE_LAMPORTS = 80_000_000n; // 0.08 SOL per leg
const MIN_TRADES = 10; // ignore coins with almost no history
const REF_TRADE = 3; // early reference price is taken at this trade
const PEAK_MULT = 2.0; // run-up must reach this x the early reference
const DIP_RATIO = 0.62; // buy only at or below this x the peak
const MIN_PEAK_AGE_SLOTS = 20; // the peak must be at least this old
const BOUNCE_TICKS = 2; // buy only after this many rising batches off the dip
const MIN_REAL_SOL = 2; // real SOL reserves floor for a tradeable coin
const MAX_LEGS_PER_COIN = 3; // separate round trips allowed per coin
const LEG_COOLDOWN_SLOTS = 200; // slots between legs on the same coin
const TAKE_PROFIT = 1.3; // sell the leg at +30%
const TRAIL_ARM = 1.15; // arm the trailing stop at +15%
const TRAIL_DROP = 0.92; // sell on an 8% fall from the leg's peak
const STOP_LOSS = 0.65; // wide stop: sell at -35%
const STALE_SLOTS = 1500; // give up on a leg after this long
const SLIPPAGE_BPS = 500;

// ------------------------------------------------------------------ helpers

/** SOL per token from a curve's virtual reserves. */
function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

interface Leg {
  tokens: bigint;
  /** Tokens already ordered to sell, fill still pending (fills land 2 slots later). */
  pendingSell: bigint;
  entryPrice: number;
  peak: number;
  entrySlot: number;
}

/** Retire tokens from the oldest legs first, pending sells before holdings. */
function retireTokens(coin: Coin, tokens: bigint, sold: boolean): void {
  let left = tokens;
  while (left > 0n && coin.legs.length > 0) {
    const leg = coin.legs[0] as Leg;
    if (sold) {
      const fromPending = leg.pendingSell < left ? leg.pendingSell : left;
      leg.pendingSell -= fromPending;
      left -= fromPending;
      if (left === 0n) break;
      const fromHeld = leg.tokens < left ? leg.tokens : left;
      leg.tokens -= fromHeld;
      left -= fromHeld;
    } else {
      // Rejected / failed sell: the tokens never left, only the pending mark.
      const fromPending = leg.pendingSell < left ? leg.pendingSell : left;
      leg.pendingSell -= fromPending;
      left -= fromPending;
    }
    if (leg.tokens === 0n && leg.pendingSell === 0n) coin.legs.shift();
  }
  // Drop any fully retired legs left at the front.
  while (
    coin.legs.length > 0 &&
    (coin.legs[0] as Leg).tokens === 0n &&
    (coin.legs[0] as Leg).pendingSell === 0n
  ) {
    coin.legs.shift();
  }
}

interface Coin {
  refPrice: number; // price at REF_TRADE
  peak: number; // highest price seen since the coin appeared
  peakSlot: number; // slot the peak was set
  trades: number; // TradeEvents seen
  lastBuy: boolean; // the latest trade on this coin was a buy
  legs: Leg[]; // open round trips on this coin
  lastLegSlot: number; // slot the last leg on this coin was opened
  lastSlot: number; // slot of the last tape update
  lastPrice: number; // price at the last tape update
  upTicks: number; // consecutive batches the price rose
}

const coins = new Map<string, Coin>();

/** Fold this batch's fills into the leg book. */
function applyFills(fills: Fill[]): void {
  for (const fill of fills) {
    const coin = coins.get(fill.mint);
    if (coin === undefined) continue;
    const tokens = BigInt(fill.token_amount);
    if (fill.side === "buy") {
      if (fill.status !== "filled" || tokens === 0n) continue;
      const quote = BigInt(fill.quote_lamports);
      const entryPrice = Number(quote) / Number(tokens);
      coin.legs.push({
        tokens,
        pendingSell: 0n,
        entryPrice,
        peak: entryPrice,
        entrySlot: fill.slot,
      });
    } else if (tokens > 0n) {
      // Sell or harness close: filled moves tokens out, rejected/failed only
      // releases the pending mark (nothing was traded).
      retireTokens(coin, tokens, fill.status === "filled");
    }
  }
}

/** Update a coin's tape from one trade event in this batch. */
function observeTrade(
  state: BotState,
  mint: string,
  isBuy: boolean,
  slot: number,
): void {
  const curve = state.curves.get(mint);
  if (curve === undefined || curve.complete) return;
  const price = priceOf(
    curve.virtual_quote_reserves,
    curve.virtual_token_reserves,
  );
  if (!(price > 0)) return;
  let coin = coins.get(mint);
  if (coin === undefined) {
    coin = {
      refPrice: 0,
      peak: price,
      peakSlot: slot,
      trades: 0,
      lastBuy: isBuy,
      legs: [],
      lastLegSlot: -1_000_000,
      lastSlot: slot,
      lastPrice: price,
      upTicks: 0,
    };
    coins.set(mint, coin);
  }
  coin.trades += 1;
  coin.lastBuy = isBuy;
  // One uptick check per batch: the price is the batch-end price, so only
  // the first trade of a new slot compares against the previous batch.
  if (slot !== coin.lastSlot) {
    coin.upTicks = price > coin.lastPrice ? coin.upTicks + 1 : 0;
    coin.lastSlot = slot;
    coin.lastPrice = price;
  }
  if (coin.trades === REF_TRADE) coin.refPrice = price;
  if (price > coin.peak) {
    coin.peak = price;
    coin.peakSlot = slot;
  }
}

// ------------------------------------------------------------------ the bot

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];
    const slot = batch.slot;

    applyFills(batch.fills);

    // Tape first: every trade in this batch's events updates its coin.
    for (const event of batch.events) {
      if (event.event === "TradeEvent") {
        observeTrade(state, event.mint, event.is_buy, slot);
      }
    }

    // Tokens already committed to a sell in this reply, per mint: fills land
    // two slots later, so the position still shows them until then.
    const committedSell = new Map<string, bigint>();

    // Exits first: every open leg is checked against its own rules.
    for (const [mint, coin] of coins) {
      if (coin.legs.length === 0) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const holding = state.positions.get(mint);
      if (holding === undefined || holding.token_amount === 0n) continue;
      const price = priceOf(
        curve.virtual_quote_reserves,
        curve.virtual_token_reserves,
      );
      if (!(price > 0)) continue;
      // Tokens actually free to sell: position minus sells already pending
      // from earlier replies minus sells committed in this reply.
      let pending = 0n;
      for (const leg of coin.legs) pending += leg.pendingSell;
      let available = holding.token_amount - pending;
      const already = committedSell.get(mint) ?? 0n;
      available -= already;
      for (const leg of [...coin.legs]) {
        if (available <= 0n) break;
        const sellable = leg.tokens - leg.pendingSell;
        if (sellable <= 0n) continue;
        if (price > leg.peak) leg.peak = price;
        const armed = leg.peak >= TRAIL_ARM * leg.entryPrice;
        const takeProfit = price >= TAKE_PROFIT * leg.entryPrice;
        const trailing =
          armed && price <= TRAIL_DROP * leg.peak;
        const stopped = price <= STOP_LOSS * leg.entryPrice;
        const stale = slot - leg.entrySlot > STALE_SLOTS;
        if (takeProfit || trailing || stopped || stale) {
          const amount = sellable < available ? sellable : available;
          orders.push({
            side: "sell",
            mint,
            token_amount: amount,
            max_slippage_bps: SLIPPAGE_BPS,
          });
          leg.pendingSell += amount;
          committedSell.set(mint, (committedSell.get(mint) ?? 0n) + amount);
          available -= amount;
        }
      }
    }

    // Entries: only coins that traded in this batch, cheapest test first.
    if (state.committedPositionCount() < state.hello.caps.max_open_positions) {
      const seen = new Set<string>();
      for (const event of batch.events) {
        if (event.event !== "TradeEvent") continue;
        const mint = event.mint;
        if (seen.has(mint)) continue;
        seen.add(mint);
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const coin = coins.get(mint);
        if (coin === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (coin.trades < MIN_TRADES) continue;
        if (!(coin.refPrice > 0)) continue;
        if (coin.peak < PEAK_MULT * coin.refPrice) continue;
        if (slot - coin.peakSlot < MIN_PEAK_AGE_SLOTS) continue;
        const price = priceOf(
          curve.virtual_quote_reserves,
          curve.virtual_token_reserves,
        );
        if (!(price > 0)) continue;
        if (price > DIP_RATIO * coin.peak) continue;
        if (!coin.lastBuy) continue;
        if (coin.upTicks < BOUNCE_TICKS) continue;
        if (curve.real_quote_reserves < BigInt(MIN_REAL_SOL) * LAMPORTS_PER_SOL) continue;
        if (coin.legs.length >= MAX_LEGS_PER_COIN) continue;
        if (slot - coin.lastLegSlot < LEG_COOLDOWN_SLOTS) continue;
        if (state.positions.has(mint) && coin.legs.length === 0) {
          // Tokens held but no leg on the books (e.g. a harness close is
          // pending): do not stack a fresh leg on an untracked holding.
          continue;
        }
        const cap = state.maxBuyLamports(mint);
        if (cap < 10_000_000n) continue; // guardrail: round trip >= 0.01 SOL
        const stake = STAKE_LAMPORTS < cap ? STAKE_LAMPORTS : cap;
        const txFee = state.txFeeLamports();
        if (state.freeCashLamports() < stake + txFee) continue;
        orders.push({
          side: "buy",
          mint,
          quote_lamports: stake,
          max_slippage_bps: SLIPPAGE_BPS,
        });
        coin.lastLegSlot = slot;
        // One buy per coin per batch; a second coin in this batch may still
        // enter below, up to the reply cap.
      }
    }

    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
