"use client";

import { type FormEvent, type KeyboardEvent, useEffect, useState, useSyncExternalStore } from "react";
import { signalHttpUrl } from "@/lib/signal";

const EVENTS = ["link", "join", "direct", "relay", "failed", "dropped"] as const;
const RANGES = [7, 30, 90] as const;
const FETCH_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

type StatsEvent = (typeof EVENTS)[number];
type Counts = Record<StatsEvent, number>;
type Day = Counts & { day: string };
type RouteRow = {
  day: string;
  event: string;
  pair: string;
  protocol: string;
  local: string;
  remote: string;
  sender: string;
  receiver: string;
  count: number;
};
type StatsReply = {
  since: string;
  today: string;
  rows: { day: string; event: string; count: number }[];
  routes?: RouteRow[];
  turn: { usedGb: number; capGb: number; freeGb: number; days: number } | null;
};

const card = "rounded-2xl border border-zinc-200 bg-white p-4 sm:p-5 dark:border-zinc-800 dark:bg-zinc-900";
const muted = "text-zinc-600 dark:text-zinc-400";
const buttonClass =
  "rounded-lg border border-zinc-300 px-4 py-2 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800";

const number = new Intl.NumberFormat("en");
const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const longDate = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const STORAGE_KEY = "beam-stats-password";
const listeners = new Set<() => void>();
let unsavedPassword = "";

function subscribeToPassword(callback: () => void) {
  listeners.add(callback);
  window.addEventListener("storage", callback);
  return () => {
    listeners.delete(callback);
    window.removeEventListener("storage", callback);
  };
}

function readPassword() {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return unsavedPassword;
  }
}

function savePassword(password: string | null) {
  unsavedPassword = password ?? "";
  try {
    if (password) localStorage.setItem(STORAGE_KEY, password);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {}
  for (const listener of listeners) listener();
}

function usePassword() {
  return useSyncExternalStore(subscribeToPassword, readPassword, () => null);
}

function emptyCounts(): Counts {
  return { link: 0, join: 0, direct: 0, relay: 0, failed: 0, dropped: 0 };
}

function isEvent(value: string): value is StatsEvent {
  return (EVENTS as readonly string[]).includes(value);
}

function toDays(reply: StatsReply): Day[] {
  const byDay = new Map<string, Day>();
  const end = Date.parse(`${reply.today}T00:00:00Z`);
  for (let time = Date.parse(`${reply.since}T00:00:00Z`); time <= end; time += DAY_MS) {
    const day = new Date(time).toISOString().slice(0, 10);
    byDay.set(day, { day, ...emptyCounts() });
  }
  for (const row of reply.rows) {
    const day = byDay.get(row.day);
    if (day && isEvent(row.event)) day[row.event] += row.count;
  }
  return [...byDay.values()];
}

function dateOf(day: string, format: Intl.DateTimeFormat) {
  return format.format(Date.parse(`${day}T00:00:00Z`));
}

function plural(count: number, word: string) {
  return `${number.format(count)} ${word}${count === 1 ? "" : "s"}`;
}

class StatsError extends Error {
  constructor(readonly status: number | null) {
    super(`Stats request failed: ${status ?? "network"}`);
  }
}

function messageFor(error: unknown) {
  const status = error instanceof StatsError ? error.status : null;
  if (status === 401) return "That password didn't work.";
  if (status === 429) return "Too many tries. Wait a minute, then try again.";
  if (status === null) return "Couldn't reach Beam's server. Check your connection and try again.";
  return "Couldn't load the stats. Try again in a moment.";
}

async function fetchStats(password: string): Promise<StatsReply> {
  let response: Response;
  try {
    response = await fetch(`${signalHttpUrl()}/stats?days=${FETCH_DAYS}`, {
      headers: { Authorization: `Bearer ${password}` },
      cache: "no-store",
    });
  } catch {
    throw new StatsError(null);
  }
  if (!response.ok) throw new StatsError(response.status);
  return response.json();
}

type Loaded = { request: string; password: string; reply: StatsReply };
type Failure = { request: string; message: string };

export function Stats() {
  const password = usePassword();
  const [range, setRange] = useState<number>(30);
  const [refreshes, setRefreshes] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const request = `${password}|${refreshes}`;

  useEffect(() => {
    if (!password) return;
    let current = true;
    fetchStats(password).then(
      (reply) => {
        if (current) setLoaded({ request, password, reply });
      },
      (error: unknown) => {
        if (!current) return;
        if (error instanceof StatsError && error.status === 401) {
          setLoginError(messageFor(error));
          savePassword(null);
          return;
        }
        setFailure({ request, message: messageFor(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [password, request]);

  if (password === null) return null;
  if (password === "") {
    return (
      <LoginForm
        error={loginError}
        onSubmit={(value) => {
          setLoginError(null);
          savePassword(value);
        }}
      />
    );
  }

  const reply = loaded?.password === password ? loaded.reply : null;
  const error = failure?.request === request ? failure.message : null;
  const loading = loaded?.request !== request && !error;

  return (
    <div className="flex flex-col gap-6 sm:gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-4">
            <h1 className="text-[28px] leading-tight font-semibold tracking-tight sm:text-4xl">Stats</h1>
            <button
              type="button"
              onClick={() => {
                setLoginError(null);
                savePassword(null);
              }}
              className={`py-2 text-sm underline-offset-4 hover:text-foreground hover:underline sm:hidden ${muted}`}
            >
              Log out
            </button>
          </div>
          <p className={`text-[15px] ${muted}`}>Counts only, with no IPs, rooms or files. Days are in UTC.</p>
        </div>
        <div className="flex items-center gap-2.5">
          <select
            aria-label="Date range"
            value={range}
            onChange={(event) => setRange(Number(event.target.value))}
            className="h-11 min-w-0 rounded-lg border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-900"
          >
            {RANGES.map((days) => (
              <option key={days} value={days}>
                Last {days} days
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setRefreshes((value) => value + 1)}
            disabled={loading}
            className={`h-11 ${buttonClass} disabled:opacity-60`}
          >
            {loading ? "Loading…" : "Refresh"}
          </button>
          <button
            type="button"
            onClick={() => {
              setLoginError(null);
              savePassword(null);
            }}
            className={`hidden h-11 sm:block ${buttonClass}`}
          >
            Log out
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className={card}>
          {error}
        </p>
      )}
      {reply && <Report days={toDays(reply).slice(-range)} turn={reply.turn} routes={reply.routes ?? []} />}
      {!reply && !error && <p className={muted}>Loading…</p>}
    </div>
  );
}

function LoginForm({ error, onSubmit }: { error: string | null; onSubmit: (password: string) => void }) {
  const [value, setValue] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (value) onSubmit(value);
  }

  return (
    <div className="mx-auto flex w-full max-w-[460px] flex-col gap-5 pt-6 sm:pt-12">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[28px] leading-tight font-semibold tracking-tight sm:text-4xl">Stats</h1>
        <p className={`text-[15px] ${muted}`}>Enter your stats password to see how Beam is being used.</p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor="stats-password" className="text-sm font-medium">
          Password
        </label>
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            id="stats-password"
            type="password"
            autoComplete="current-password"
            required
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-describedby={error ? "stats-password-error" : undefined}
            aria-invalid={error ? true : undefined}
            className="h-11 w-full min-w-0 rounded-lg border border-zinc-300 bg-transparent px-3 text-base sm:flex-1 dark:border-zinc-700"
          />
          <button type="submit" className={`h-11 ${buttonClass}`}>
            Open stats
          </button>
        </div>
        {error && (
          <p id="stats-password-error" role="alert" className="text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}
      </form>
    </div>
  );
}

function Report({ days, turn, routes }: { days: Day[]; turn: StatsReply["turn"]; routes: RouteRow[] }) {
  const total = days.reduce<Counts>((sum, day) => {
    for (const event of EVENTS) sum[event] += day[event];
    return sum;
  }, emptyCounts());
  const finished = total.direct + total.relay;
  const attempts = finished + total.failed + total.dropped;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <Tile label="Links created" value={total.link} />
        <Tile label="Receivers joined" value={total.join} />
        <Tile
          label="Transfers finished"
          value={finished}
          note={`${number.format(total.direct)} direct · ${number.format(total.relay)} relay`}
        />
        <Tile
          label="Success rate"
          value={attempts > 0 ? `${Math.round((finished / attempts) * 100)}%` : "–"}
          note={attempts > 0 ? `of ${plural(attempts, "attempt")}` : "No attempts yet"}
        />
        <Tile label="Couldn't connect" value={total.failed} />
        <Tile label="Dropped mid-transfer" value={total.dropped} />
      </div>
      <TransfersChart days={days} />
      <Routes routes={routes.filter((row) => days.length > 0 && row.day >= days[0].day)} />
      <RelayUsage turn={turn} />
      <DayTable days={days} />
    </>
  );
}

function Tile({ label, value, note }: { label: string; value: number | string; note?: string }) {
  return (
    <div className={`${card} flex min-w-0 flex-col gap-1`}>
      <p className={`text-sm ${muted}`}>{label}</p>
      <p className="text-[28px] leading-tight font-semibold sm:text-[32px]">
        {typeof value === "number" ? number.format(value) : value}
      </p>
      {note && <p className={`text-[13px] ${muted}`}>{note}</p>}
    </div>
  );
}

function TransfersChart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const finished = days.map((day) => day.direct + day.relay);
  const max = Math.max(...finished, 0);
  const scale = Math.max(max, 1);
  const total = finished.reduce((sum, value) => sum + value, 0);
  const shown = active === null ? null : days[active];
  const middle = Math.floor((days.length - 1) / 2);

  function move(event: KeyboardEvent) {
    const last = days.length - 1;
    const next =
      event.key === "ArrowRight"
        ? Math.min((active ?? -1) + 1, last)
        : event.key === "ArrowLeft"
          ? Math.max((active ?? last + 1) - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setActive(next);
  }

  return (
    <section className={`${card} flex flex-col gap-4`}>
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">Transfers finished per day</h2>
        <p className={`text-sm ${muted}`}>
          {plural(total, "transfer")} in {plural(days.length, "day")}
        </p>
      </div>
      <div
        tabIndex={0}
        role="img"
        aria-label={`Bar chart of transfers finished per day: ${plural(total, "transfer")} in ${plural(days.length, "day")}, at most ${number.format(max)} in one day. Use the table below for each day.`}
        onKeyDown={move}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        className="relative rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-500"
      >
        <div className="relative h-44 sm:h-52">
          <div className="absolute inset-x-0 top-0 border-t border-dashed border-zinc-200 dark:border-zinc-800" />
          <span className={`absolute top-1 left-0 text-xs ${muted}`}>{number.format(max)}</span>
          <div className="absolute inset-0 flex items-end gap-[2px] pt-6">
            {days.map((day, index) => {
              const value = finished[index];
              return (
                <div
                  key={day.day}
                  onPointerEnter={() => setActive(index)}
                  onPointerDown={() => setActive(index)}
                  className="flex h-full min-w-0 flex-1 items-end justify-center"
                >
                  {value > 0 && (
                    <div
                      style={{ height: `${(value / scale) * 100}%` }}
                      className={`w-full max-w-6 rounded-t-[4px] ${
                        active === index ? "bg-sky-800 dark:bg-sky-300" : "bg-sky-600 dark:bg-sky-500"
                      }`}
                    />
                  )}
                </div>
              );
            })}
          </div>
          {shown && active !== null && (
            <div
              aria-hidden="true"
              style={{ left: `${((active + 0.5) / days.length) * 100}%` }}
              className={`pointer-events-none absolute top-0 z-10 w-max max-w-[220px] rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[13px] shadow-md dark:border-zinc-700 dark:bg-zinc-800 ${
                active < days.length / 3
                  ? "translate-x-4"
                  : active > (days.length * 2) / 3
                    ? "-translate-x-[calc(100%+1rem)]"
                    : "-translate-x-1/2"
              }`}
            >
              <p className="font-medium">{dateOf(shown.day, longDate)}</p>
              <p>{plural(shown.direct + shown.relay, "transfer")}</p>
              <p className={muted}>
                {number.format(shown.direct)} direct · {number.format(shown.relay)} relay
              </p>
            </div>
          )}
        </div>
        <div className="border-t border-zinc-300 dark:border-zinc-700" />
        <div className={`relative mt-1.5 h-4 text-xs ${muted}`}>
          <span className="absolute left-0">{dateOf(days[0].day, shortDate)}</span>
          {days.length > 2 && (
            <span
              style={{ left: `${((middle + 0.5) / days.length) * 100}%` }}
              className="absolute -translate-x-1/2"
            >
              {dateOf(days[middle].day, shortDate)}
            </span>
          )}
          <span className="absolute right-0">{dateOf(days[days.length - 1].day, shortDate)}</span>
        </div>
      </div>
    </section>
  );
}

const ADDRESS_NAMES: Record<string, string> = {
  host: "local",
  srflx: "public",
  prflx: "discovered",
  relay: "relay",
};

const OUTCOME_NAMES: Record<string, string> = {
  direct: "Finished directly",
  relay: "Finished through the relay",
  failed: "Couldn't connect",
  dropped: "Dropped mid-transfer",
};

function addressList(list: string): string {
  if (list === "none") return "nothing";
  return list
    .split("+")
    .map((type) => ADDRESS_NAMES[type] ?? type)
    .join(", ");
}

function routeName(pair: string): string {
  if (pair === "none") return "No route found";
  if (pair.includes("relay")) return "Through the relay";
  if (pair === "host-host") return "Straight across the local network";
  return "Direct, through the routers";
}

function routeNote({ event, pair, local, remote }: RouteRow): string {
  const sent = local.split("+");
  const received = remote.split("+");
  if (event === "direct" && pair === "host-host") return "Both devices were on the same network and found each other.";
  if (event === "direct") return "The devices reached each other directly through their routers.";
  if (event === "failed" && !sent.includes("relay") && !received.includes("relay")) {
    return "No relay was available, so there was nothing to fall back on.";
  }
  if (!received.includes("host") && sent.includes("host")) {
    return "The receiver didn't share a local address, so a direct link wasn't possible even on the same network. Some browsers hold it back, Safari on iPhone among them.";
  }
  if (!sent.includes("host") && received.includes("host")) {
    return "The sender didn't share a local address, so a direct link wasn't possible even on the same network.";
  }
  if (!sent.includes("host") && !received.includes("host")) {
    return "Neither device shared a local address, so only a route through the routers or the relay was possible.";
  }
  return "Both devices shared local addresses but couldn't reach each other: different networks, or a firewall, VPN or the computer's Local Network setting got in the way.";
}

function Routes({ routes }: { routes: RouteRow[] }) {
  const grouped = new Map<string, RouteRow>();
  for (const row of routes) {
    const key = [row.event, row.pair, row.protocol, row.local, row.remote, row.sender, row.receiver].join("|");
    const existing = grouped.get(key);
    if (existing) existing.count += row.count;
    else grouped.set(key, { ...row });
  }
  const rows = [...grouped.values()].sort((a, b) => b.count - a.count);

  return (
    <section className={`${card} flex flex-col gap-3`}>
      <h2 className="font-semibold">How connections were made</h2>
      {rows.length === 0 ? (
        <p className={`text-sm ${muted}`}>Nothing recorded in this range yet.</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((row) => (
            <li
              key={[row.event, row.pair, row.protocol, row.local, row.remote, row.sender, row.receiver].join("|")}
              className="flex flex-col gap-1 border-t border-zinc-200 py-3 first:border-t-0 first:pt-0 last:pb-0 dark:border-zinc-800"
            >
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold tabular-nums">{number.format(row.count)}×</span>
                <span className="font-medium">{OUTCOME_NAMES[row.event] ?? row.event}</span>
                <span className={`text-sm ${muted}`}>
                  {row.sender} → {row.receiver}
                </span>
              </p>
              <p className="text-sm">
                {routeName(row.pair)}
                {row.pair !== "none" && (
                  <span className={muted}>
                    {" "}
                    ({row.pair.replace("-", " ↔ ")}
                    {row.protocol !== "none" && `, ${row.protocol.toUpperCase()}`})
                  </span>
                )}
              </p>
              <p className={`text-[13px] ${muted}`}>
                Sender offered {addressList(row.local)}. Receiver offered {addressList(row.remote)}.
              </p>
              <p className={`text-[13px] ${muted}`}>{routeNote(row)}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RelayUsage({ turn }: { turn: StatsReply["turn"] }) {
  if (!turn) {
    return (
      <section className={`${card} flex flex-col gap-1`}>
        <h2 className="font-semibold">Relay data</h2>
        <p className={`text-sm ${muted}`}>
          Couldn&apos;t read the usage from Cloudflare right now. Beam hands out no relay access until it can.
        </p>
      </section>
    );
  }
  const share = Math.min(turn.usedGb / turn.capGb, 1);
  const gb = (value: number) => `${value.toLocaleString("en", { maximumFractionDigits: 2 })} GB`;
  return (
    <section className={`${card} flex flex-col gap-3`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-semibold">Relay data, last {turn.days} days</h2>
        <p className="text-sm">
          <span className="font-semibold">{gb(turn.usedGb)}</span>
          <span className={muted}> of {gb(turn.capGb)}</span>
        </p>
      </div>
      <div
        role="meter"
        aria-label={`Relay data used in the last ${turn.days} days`}
        aria-valuemin={0}
        aria-valuemax={turn.capGb}
        aria-valuenow={turn.usedGb}
        aria-valuetext={`${gb(turn.usedGb)} of ${gb(turn.capGb)}`}
        className="h-2 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
      >
        {share > 0 && (
          <div
            style={{ width: `${share * 100}%` }}
            className="h-full min-w-2 rounded-full bg-sky-600 dark:bg-sky-500"
          />
        )}
      </div>
      <p className={`text-[13px] ${muted}`}>
        From Cloudflare, an estimate. Cloudflare&apos;s free allowance is {gb(turn.freeGb)} a month. At {gb(turn.capGb)}{" "}
        Beam stops handing out relay access and cancels what it already gave out.
      </p>
    </section>
  );
}

function DayTable({ days }: { days: Day[] }) {
  return (
    <details className={`${card} group`}>
      <summary className="font-semibold">Show as table</summary>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[560px] text-left text-sm tabular-nums">
          <thead className={muted}>
            <tr>
              <th className="py-2 pr-4 font-medium">Day</th>
              <th className="py-2 pr-4 text-right font-medium">Links</th>
              <th className="py-2 pr-4 text-right font-medium">Joined</th>
              <th className="py-2 pr-4 text-right font-medium">Direct</th>
              <th className="py-2 pr-4 text-right font-medium">Relay</th>
              <th className="py-2 pr-4 text-right font-medium">Couldn&apos;t connect</th>
              <th className="py-2 text-right font-medium">Dropped</th>
            </tr>
          </thead>
          <tbody>
            {[...days].reverse().map((day) => (
              <tr key={day.day} className="border-t border-zinc-200 dark:border-zinc-800">
                <td className="py-2 pr-4 whitespace-nowrap">{dateOf(day.day, longDate)}</td>
                <td className="py-2 pr-4 text-right">{number.format(day.link)}</td>
                <td className="py-2 pr-4 text-right">{number.format(day.join)}</td>
                <td className="py-2 pr-4 text-right">{number.format(day.direct)}</td>
                <td className="py-2 pr-4 text-right">{number.format(day.relay)}</td>
                <td className="py-2 pr-4 text-right">{number.format(day.failed)}</td>
                <td className="py-2 text-right">{number.format(day.dropped)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
