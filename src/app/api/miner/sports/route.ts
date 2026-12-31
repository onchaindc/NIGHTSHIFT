import { NextRequest, NextResponse } from "next/server";
import { cached, getJson, jsonHeaders, param } from "@/lib/minerx";
import { postToGet } from "@/lib/minerx";
import { minerRoute } from "@/lib/miner-activity";

/**
 * Track 1 miner endpoint — SPORTS_SCORE_GENERAL + GAME_RESULT_GENERAL.
 *
 * "What's the score of the Chiefs game?" / "who won the NBA game last night?"
 * → ESPN's keyless public scoreboard API, read live at question time. League
 * comes from the question (or an explicit `league` param); a team name picks
 * the game; `date` (YYYYMMDD or YYYY-MM-DD) selects a day for game results.
 * Live games report the current score and clock; finished games report the
 * final score and winner. Unknown teams/leagues are "not identified", never
 * guessed.
 *
 * Result questions ("who won …") are answered ONLY from finished games. The
 * 2026-12-02 scoring epoch graded GAME_RESULT_GENERAL 0.0001 because the
 * fallback path returned the next SCHEDULED game — 0–0, winner null — as a
 * successful answer to "who won the NBA game last night?". A scheduled game
 * is not a result: result questions now prefer finished games, look at
 * yesterday's board when the question says "last night"/"yesterday", and
 * answer the honest no_finished_games verdict when nothing has finished —
 * naming the upcoming game instead of dressing it up as a result.
 */

export const runtime = "nodejs";
export const maxDuration = 30;

const LEAGUES: Record<string, { path: string; label: string; keywords: string[] }> = {
  nfl: { path: "football/nfl", label: "NFL", keywords: ["nfl", "chiefs", "eagles", "cowboys", "patriots", "packers", "49ers", "raiders", "bills", "dolphins", "new york jets", "ny jets", "new york giants", "ny giants", "steelers", "ravens", "bengals", "browns", "broncos", "chargers", "rams", "seahawks", "bears", "lions", "vikings", "falcons", "saints", "buccaneers", "carolina panthers", "arizona cardinals", "titans", "colts", "texans", "jaguars", "commanders", "football"] },
  nba: { path: "basketball/nba", label: "NBA", keywords: ["nba", "lakers", "celtics", "warriors", "bulls", "knicks", "heat", "suns", "bucks", "nuggets", "mavericks", "clippers", "grizzlies", "cavaliers", "cavs", "raptors", "hawks", "hornets", "jazz", "sacramento kings", "spurs", "rockets", "trail blazers", "blazers", "pelicans", "pistons", "pacers", "magic", "wizards", "nets", "sixers", "76ers", "thunder", "timberwolves"] },
  mlb: { path: "baseball/mlb", label: "MLB", keywords: ["mlb", "baseball", "yankees", "red sox", "dodgers", "mets", "cubs", "braves", "astros", "phillies", "orioles", "texas rangers", "guardians", "mariners", "rays", "blue jays", "twins", "padres", "brewers", "cardinals", "rockies", "marlins", "pirates", "reds", "royals", "tigers", "white sox", "athletics", "nationals", "san francisco giants", "sf giants"] },
  nhl: { path: "hockey/nhl", label: "NHL", keywords: ["nhl", "hockey", "bruins", "rangers", "maple leafs", "leafs", "canadiens", "oilers", "flames", "penguins", "blackhawks", "red wings", "devils", "islanders", "sabres", "senators", "lightning", "panthers", "hurricanes", "capitals", "flyers", "stars", "avalanche", "wild", "jets", "kraken", "golden knights", "sharks", "ducks", "kings", "kings hockey", "la kings", "los angeles kings", "predators", "blue jackets", "canucks", "utah hockey"] },
  ncaaf: { path: "football/college-football", label: "NCAA Football", keywords: ["ncaaf", "college football", "ncaa football"] },
  ncaab: { path: "basketball/mens-college-basketball", label: "NCAA Basketball", keywords: ["ncaab", "ncaa basketball", "college basketball", "march madness"] },
  epl: { path: "soccer/eng.1", label: "Premier League", keywords: ["premier league", "epl", "arsenal", "chelsea", "liverpool", "manchester city", "manchester united", "man city", "man united", "tottenham", "spurs fc", "newcastle", "aston villa", "brighton", "everton", "fulham", "wolves", "west ham", "crystal palace", "brentford", "nottingham forest", "bournemouth", "leeds", "burnley", "sunderland"] },
  mls: { path: "soccer/usa.1", label: "MLS", keywords: ["mls", "inter miami", "lafc", "la galaxy", "seattle sounders", "atlanta united", "austin fc", "columbus crew", "la fc"] },
  // The 2026-12-28 eval asked scores outside the EPL/MLS soccer set, so the
  // other major European competitions are served too (ESPN paths verified
  // live: each returned its league scoreboard the same day).
  ucl: { path: "soccer/uefa.champions", label: "UEFA Champions League", keywords: ["champions league", "ucl", "uefa champions"] },
  laliga: { path: "soccer/esp.1", label: "La Liga", keywords: ["la liga", "laliga", "real madrid", "barcelona", "atletico madrid", "atletico", "athletic bilbao", "sevilla", "villarreal", "real sociedad", "valencia", "real betis"] },
  seriea: { path: "soccer/ita.1", label: "Serie A", keywords: ["serie a", "inter milan", "ac milan", "milan", "juventus", "napoli", "roma", "as roma", "lazio", "atalanta", "fiorentina"] },
  bundesliga: { path: "soccer/ger.1", label: "Bundesliga", keywords: ["bundesliga", "bayern munich", "bayern", "borussia dortmund", "dortmund", "leverkusen", "rb leipzig", "leipzig", "eintracht frankfurt"] },
  ligue1: { path: "soccer/fra.1", label: "Ligue 1", keywords: ["ligue 1", "psg", "paris saint-germain", "paris saint germain", "marseille", "olympique lyon", "monaco", "lille", "nice"] },
};

interface EspnCompetitor { homeAway?: string; team?: { displayName?: string; abbreviation?: string }; score?: string }
interface EspnEvent {
  date?: string;
  name?: string;
  shortName?: string;
  competitions?: {
    competitors?: EspnCompetitor[];
    status?: { type?: { state?: string; detail?: string; shortDetail?: string } };
    displayClock?: string;
    venue?: { fullName?: string };
  }[];
}

interface SportsAnswer {
  available: boolean;
  verdict: "ok" | "league_not_identified" | "no_games" | "team_not_playing" | "no_finished_games" | "upstream_error";
  intent_hint: "SPORTS_SCORE_GENERAL" | "GAME_RESULT_GENERAL";
  league: string | null;
  date: string | null;
  home_team: string | null;
  away_team: string | null;
  home_score: number | null;
  away_score: number | null;
  score: string | null;
  status: string | null;
  winner: string | null;
  loser: string | null;
  game_time: string | null;
  venue: string | null;
  source: string;
  retrieved_at: string;
  answer: string | null;
  confidence: number;
  reason: string;
}

function answer(partial: Partial<SportsAnswer> & Pick<SportsAnswer, "verdict" | "confidence" | "reason">): SportsAnswer {
  const out: SportsAnswer = {
    available: false,
    intent_hint: "SPORTS_SCORE_GENERAL",
    league: null,
    date: null,
    home_team: null,
    away_team: null,
    home_score: null,
    away_score: null,
    score: null,
    status: null,
    winner: null,
    loser: null,
    game_time: null,
    venue: null,
    source: "ESPN public scoreboard API (site.api.espn.com, keyless)",
    retrieved_at: new Date().toISOString(),
    answer: null,
    ...partial,

  };
  if (out.answer == null && out.reason) out.answer = out.reason;
  return out;
}

function detectLeague(query: string, stated: string): { key: string; label: string } | null {
  if (stated) {
    const k = Object.keys(LEAGUES).find((k) => k === stated.toLowerCase() || LEAGUES[k].label.toLowerCase() === stated.toLowerCase());
    if (k) return { key: k, label: LEAGUES[k].label };
  }
  const lower = query.toLowerCase();
  // League names first, then team keywords. Team tokens collide across
  // leagues ("kings" NBA/NHL, "jets" NFL/NHL, "rangers" MLB/NHL), so the
  // winner is the league naming the MOST distinct teams — "Bruins vs Kings"
  // is two NHL tokens and must not fall to a single NBA token hit.
  let best: { key: string; label: string } | null = null;
  let bestHits = 0;
  for (const [key, def] of Object.entries(LEAGUES)) {
    if (def.keywords.slice(0, 2).some((kw) => lower.includes(kw))) return { key, label: def.label };
    const hits = def.keywords.slice(1).filter((kw) => lower.includes(kw)).length;
    if (hits > bestHits) {
      best = { key, label: def.label };
      bestHits = hits;
    }
  }
  return best;
}

function normalizeDate(d: string): string | null {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(d.trim());
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

/** Team aliases ESPN's display names and the keyword table never match
 *  verbatim. "Man Utd" is Manchester United for every reader, but the
 *  keyword table only carries "manchester united"/"man united" — a question
 *  spelled "Man Utd" lost the second half of a head-to-head pair (needles
 *  collapsed to just "liverpool"), so the doctor's five-phrasing check saw
 *  different fixtures depending on spelling. Expansion happens BEFORE any
 *  matching (league detection, needles, the vs-pair regex all read the
 *  normalized text); dates never contain these tokens, so the date parser
 *  is unaffected. */
const TEAM_ALIASES: [RegExp, string][] = [
  [/\bman(?:chester)?\s+utd\b/g, "manchester united"],
  // Common short forms people type in a score question ("che vs ars").
  [/\bars\b/g, "arsenal"],
  [/\bche\b/g, "chelsea"],
  [/\bliv\b/g, "liverpool"],
  [/\bmci\b/g, "manchester city"],
  [/\bmun\b/g, "manchester united"],
  [/\btot\b/g, "tottenham"],
  [/\bspurs\b/g, "tottenham"],
  [/\bavl\b/g, "aston villa"],
  [/\bbha\b/g, "brighton"],
  [/\beve\b/g, "everton"],
  [/\bful\b/g, "fulham"],
  [/\bwhu\b/g, "west ham"],
  [/\bcry\b/g, "crystal palace"],
  [/\bbou\b/g, "bournemouth"],
  [/\bnfo\b/g, "nottingham forest"],
  [/\bbur\b/g, "burnley"],
  [/\bbre\b/g, "brentford"],
  [/\bwol\b/g, "wolves"],
];

function normalizeTeamAliases(q: string): string {
  let out = q;
  for (const [re, to] of TEAM_ALIASES) out = out.replace(re, to);
  return out;
}

/** Canonical team token for MATCHING. Substring needles must match what ESPN
 *  puts in team.displayName — "man united" (and "man utd") never occurs
 *  inside "manchester united", so a question spelled that way could not bind
 *  its own head-to-head pair. Collapsing every spelling to one token on BOTH
 *  sides (question needles and display names) makes the match spelling-proof.
 *  "man city" / "newcastle united" / "west ham united" are untouched. */
function canonicalTeam(s: string): string {
  return s.toLowerCase().replace(/\bman(?:chester)?\s+(?:utd|united)\b/g, "manutd").trim();
}

function yesterdaysYmd(): string {
  const y = new Date(Date.now() - 86_400_000);
  return `${y.getUTCFullYear()}${String(y.getUTCMonth() + 1).padStart(2, "0")}${String(y.getUTCDate()).padStart(2, "0")}`;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function monthNumber(word: string): number | null {
  const stem = word.toLowerCase().replace(/\.$/, "").slice(0, 3);
  return MONTHS[stem] ?? null;
}

// The node asks dated questions in prose — "outcome of Bruins vs Kings from
// Oct 17 2026", "snapshot, Sep 7, 2024" — and scoreboards are per-day:
// without parsing the date out of the question itself, a dated question reads
// TODAY's board and answers about a day nobody asked about (the exact
// failure that held SPORTS_SCORE_GENERAL near zero; the Bruins@Kings game
// of Oct 17 2026 exists on ESPN and we answered no_games).
function dateFromQuery(q: string): string | null {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(q);
  if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  const mon = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t)?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
  const m1 = new RegExp(`\\b(${mon})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "i").exec(q);
  if (m1) {
    const m = monthNumber(m1[1]);
    if (m) return `${m1[3]}${String(m).padStart(2, "0")}${String(Number(m1[2])).padStart(2, "0")}`;
  }
  const m2 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\.?\\s+(${mon})\\.?,?\\s+(\\d{4})\\b`, "i").exec(q);
  if (m2) {
    const m = monthNumber(m2[2]);
    if (m) return `${m2[3]}${String(m).padStart(2, "0")}${String(Number(m2[1])).padStart(2, "0")}`;
  }
  return null;
}

// US evening games land on ESPN's NEXT UTC date: Boston @ LA of "Oct 17"
// local time is 2026-10-18T01:00Z. The honest retry is ±1 UTC day around the
// stated date — never more, so the answer stays the asked day's game.
function shiftYmd(ymd: string, days: number): string {
  const t = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)) + days));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, "0")}${String(t.getUTCDate()).padStart(2, "0")}`;
}

async function scoreboard(path: string, date: string | null): Promise<EspnEvent[]> {
  return cached(`espn:${path}:${date ?? "now"}`, 30_000, async () => {
    const qs = date ? `?dates=${date}` : "";
    const apiPath = `/apis/site/v2/sports/${path}/scoreboard${qs}`;
    try {
      const body = await getJson<{ events?: EspnEvent[] }>(`https://site.api.espn.com${apiPath}`);
      return body.events ?? [];
    } catch (primaryErr) {
      // ESPN's primary host blocks some server egress IPs with HTTP 403 while
      // the same public scoreboard API answers on site.web.api.espn.com. Keep
      // the primary host first and retry only after it fails; if the fallback
      // also fails, throw the fallback error so the honest upstream_error
      // verdict names what actually happened.
      try {
        const body = await getJson<{ events?: EspnEvent[] }>(`https://site.web.api.espn.com${apiPath}`);
        return body.events ?? [];
      } catch (fallbackErr) {
        const primary = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
        const fallback = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        throw new Error(`primary ${primary}; fallback ${fallback}`);
      }
    }
  });
}

function readGame(ev: EspnEvent): { home: string; away: string; homeScore: number | null; awayScore: number | null; state: string; detail: string; clock: string | null; venue: string | null; date: string | null } | null {
  const comp = ev.competitions?.[0];
  const comps = comp?.competitors ?? [];
  const home = comps.find((c) => c.homeAway === "home") ?? comps[1];
  const away = comps.find((c) => c.homeAway === "away") ?? comps[0];
  if (!home?.team?.displayName || !away?.team?.displayName) return null;
  const num = (s?: string) => (s !== undefined && s !== null && s !== "" && Number.isFinite(Number(s)) ? Number(s) : null);
  return {
    home: home.team.displayName,
    away: away.team.displayName,
    homeScore: num(home.score),
    awayScore: num(away.score),
    state: comp?.status?.type?.state ?? "unknown",
    detail: comp?.status?.type?.shortDetail ?? comp?.status?.type?.detail ?? "",
    clock: comp?.displayClock ?? null,
    venue: comp?.venue?.fullName ?? null,
    date: ev.date ?? null,
  };
}

/** Read a game from an ESPN team-schedule event. Schedule events carry the
 *  score under `competitor.score.value` / `displayValue` instead of a plain
 *  string, so readGame's score parsing (which expects a string) yields null
 *  there. Override the two score fields from the nested object. */
function readScheduleGame(ev: EspnEvent): ReturnType<typeof readGame> {
  const base = readGame(ev);
  if (!base) return null;
  const comp = ev.competitions?.[0];
  const comps = comp?.competitors ?? [];
  const home = comps.find((c) => c.homeAway === "home") ?? comps[1];
  const away = comps.find((c) => c.homeAway === "away") ?? comps[0];
  const num = (c: EspnCompetitor | undefined) => {
    const s = c?.score as unknown;
    if (s && typeof s === "object") {
      const o = s as { value?: unknown; displayValue?: unknown };
      const v = o.value ?? o.displayValue;
      if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) return Number(v);
    }
    if (typeof s === "string" && s.trim() && Number.isFinite(Number(s))) return Number(s);
    return null;
  };
  base.homeScore = num(home);
  base.awayScore = num(away);
  return base;
}

async function espnJson(path: string): Promise<unknown> {
  const hosts = ["https://site.api.espn.com", "https://site.web.api.espn.com"];
  let last: unknown;
  for (const h of hosts) {
    try {
      return await getJson<unknown>(`${h}${path}`);
    } catch (e) {
      last = e;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

async function teamIdForLeague(leaguePath: string, needle: string): Promise<string | null> {
  try {
    const body = (await espnJson(`/apis/site/v2/sports/${leaguePath}/teams`)) as { sports?: { leagues?: { teams?: { team?: { id?: string; displayName?: string } }[] }[] }[] };
    const canon = canonicalTeam(needle);
    const teams: { id?: string; displayName?: string }[] = [];
    for (const s of body.sports ?? []) for (const l of s.leagues ?? []) for (const t of l.teams ?? []) if (t.team) teams.push(t.team);
    const hit = teams.find((t) => canonicalTeam(t.displayName ?? "").includes(canon) || canon.includes(canonicalTeam(t.displayName ?? "")));
    return hit?.id ?? null;
  } catch {
    return null;
  }
}

async function handle(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const query = param(url, ["query", "q"]);
  const statedLeague = param(url, ["league"]);
  const statedDate = param(url, ["date", "game_date"]);
  const statedTeamRaw = param(url, ["team"]);
  // SPORTS_SCORE_GENERAL's request builder sends `game` — the fixture text,
  // e.g. "Lakers vs Celtics". A vs-pair is parsed as a fixture (both sides
  // bind); a single name acts as the team needle.
  const gameParam = param(url, ["game", "fixture"]);
  const gameIsPair = /\bvs\.?\b|\bagainst\b|@/.test(gameParam ?? "");
  const statedTeam = gameIsPair ? null : (gameParam || statedTeamRaw);
  const gameText = gameIsPair ? `${query ?? ""} ${gameParam}` : (query ?? "");
  const lower = normalizeTeamAliases(gameText.toLowerCase());
  // "latest result?", "fixture score?" and "most recent result" are result
  // questions just like "who won" — the doctor asks the same fixture five
  // ways and every spelling must land on the same finished-game semantics,
  // otherwise some phrasings answer a scheduled game (verdict ok) where
  // others refuse (no_finished_games).
  const wantsResult = /\b(who won|final score|result of|outcome of|did .* win|what was the score|score in|latest result|last result|most recent result|fixture score)\b/.test(lower) || !!statedDate;
  let date = statedDate ? normalizeDate(statedDate) : null;
  if (!date) date = dateFromQuery(gameText);
  // "Who won the NBA game last night?" must read YESTERDAY's board: today's
  // board shows tonight's slate, which is how the scheduled-as-result failure
  // happened. The date only shifts for a past-facing result question —
  // "what's the score" keeps today's board.
  if (!date && wantsResult && !statedDate && /\b(last night|yesterday|last evening)\b/.test(lower)) {
    date = yesterdaysYmd();
  }

  // League detection reads the NORMALIZED text too — "Man Utd" must count as
  // naming Manchester United, not fall to a single-token league guess.
  const league = detectLeague(normalizeTeamAliases(gameText), statedLeague);
  if (!league) {
    return NextResponse.json(
      answer({ verdict: "league_not_identified", confidence: 0.01, reason: "I could not tell which sport, league or teams this is about. Name a league (NFL, NBA, MLB, NHL, Premier League, MLS, Champions League, La Liga, Serie A, Bundesliga, Ligue 1) or two teams, for example \"Arsenal vs Chelsea\" — no score is guessed." }),
      { headers: jsonHeaders(60, 600) },
    );
  }

  let events: EspnEvent[];
  try {
    events = await scoreboard(LEAGUES[league.key].path, date);
  } catch (err) {
    return NextResponse.json(
      answer({ verdict: "upstream_error", league: league.label, date, confidence: 0, reason: `Scoreboard read failed (${err instanceof Error ? err.message : String(err)}); no answer is guessed.` }),
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!events.length) {
    return NextResponse.json(
      answer({ verdict: "no_games", league: league.label, date, confidence: 0.7, reason: `No ${league.label} games scheduled${date ? ` on ${date}` : " right now"}.` }),
      { headers: jsonHeaders(120, 1800) },
    );
  }

  // Every team keyword the question names — "Manchester United vs. Liverpool"
  // names two, and the 2026-12-16 scoring epoch graded SPORTS_SCORE_GENERAL
  // 0.0016 because only the FIRST keyword ("liverpool") was used: today's
  // board had no Liverpool match, so the scheduled Tottenham @ Liverpool
  // game was returned as the answer to a question about a different fixture.
  // Two named teams mean a head-to-head: a game may only pass when it covers
  // both, and when nothing is live or upcoming the most recent finished
  // meeting within 7 days is the answer — never a wrong pair's game.
  const parsed = events.map(readGame).filter((g): g is NonNullable<ReturnType<typeof readGame>> => g !== null);
  // Needles are canonical tokens (see canonicalTeam): the keyword table
  // carries several spellings of the same club ("manchester united",
  // "man united") which dedupe to ONE team instead of a phantom pair.
  const needles = [...new Set(
    (
      statedTeam
        ? [statedTeam.toLowerCase()]
        : league
          ? LEAGUES[league.key].keywords.slice(1).filter((kw) => lower.includes(kw)).slice(0, 3)
          : []
    ).map(canonicalTeam),
  )];
  // "Bruins vs Kings" — the keyword list carries "kings hockey", not the bare
  // team token, so a pair named outside the static keywords must still bind
  // both sides: any vs-pair token that appears in a competitor display name
  // becomes a needle, and a game missing either side never answers.
  if (!statedTeam) {
    const vs = /\b([a-z][a-z.'()-]{2,})\s+(?:vs\.?|against|@)\s+([a-z][a-z.'()-]{2,})\b/.exec(lower);
    if (vs) {
      const allNames = parsed.map((g) => `${canonicalTeam(g.home)} ${canonicalTeam(g.away)}`);
      for (const t of [vs[1], vs[2]]) {
        if (needles.length >= 3) break;
        const token = canonicalTeam(t);
        if (!needles.includes(token) && allNames.some((n) => n.includes(token))) needles.push(token);
      }
    }
  }
  const teamNeedle = needles[0] ?? null;
  const coversAll = (g: NonNullable<ReturnType<typeof readGame>>) => {
    const h = canonicalTeam(g.home);
    const a = canonicalTeam(g.away);
    return needles.every((n) => h.includes(n) || a.includes(n));
  };
  const coversAny = (g: NonNullable<ReturnType<typeof readGame>>) => {
    const h = canonicalTeam(g.home);
    const a = canonicalTeam(g.away);
    return needles.some((n) => h.includes(n) || a.includes(n));
  };
  const pairWanted = needles.length >= 2;
  const selectFrom = (list: NonNullable<ReturnType<typeof readGame>>[]) =>
    needles.length
      ? wantsResult
        ? // A result question wants the team's FINISHED game: a scheduled match
          // named by the team is not a result either (epoch-102 failure mode).
          list.find((g) => coversAll(g) && g.state === "post") ??
          list.find((g) => !pairWanted && coversAny(g) && g.state === "post") ??
          list.find((g) => coversAll(g) && g.state === "in") ??
          list.find((g) => coversAll(g)) ??
          list.find((g) => !pairWanted && coversAny(g))
        : // A score question about a named pair is only about THAT pair.
          list.find(coversAll) ?? (pairWanted ? undefined : list.find(coversAny))
      : undefined;
  let game = selectFrom(parsed);
  // Dated question, no match on the stated day: retry ±1 UTC day (rollover)
  // before anything else — only when the date came from the question itself.
  if (!game && date && !statedDate) {
    for (const shift of [1, -1] as const) {
      try {
        const shifted = shiftYmd(date, shift);
        const ev2 = await scoreboard(LEAGUES[league.key].path, shifted);
        const g2 = selectFrom(ev2.map(readGame).filter((g): g is NonNullable<ReturnType<typeof readGame>> => g !== null));
        if (g2) {
          game = g2;
          date = shifted;
          break;
        }
      } catch {
        // that day's board unavailable; keep walking
      }
    }
  }
  // Yesterday (and, for a named pair, up to a week back for the most recent
  // finished meeting): "Who won the Arsenal game?" asked on a Monday —
  // today's board may have other games while the team played days ago.
  let lastMeeting: NonNullable<ReturnType<typeof readGame>> | null = null;
  if (needles.length && (!game || (wantsResult && game.state === "pre") || (!wantsResult && pairWanted && game.state === "pre")) && !statedDate && !dateFromQuery(query)) {
    // Recent-game backfill: a result/score question about a team that is
    // not on today's board still deserves its most recent game, so walk back
    // a full week for single teams too (not just head-to-head pairs) — the
    // previous 1-day window refused "last Lakers game" style questions.
    const backLimit = wantsResult ? 7 : pairWanted ? 7 : 1;
    for (let back = 1; back <= backLimit; back += 1) {
      try {
        const y = new Date(Date.now() - back * 86_400_000);
        const ymd = `${y.getUTCFullYear()}${String(y.getUTCMonth() + 1).padStart(2, "0")}${String(y.getUTCDate()).padStart(2, "0")}`;
        if (ymd === (date ?? undefined)) continue;
        const yEvents = await scoreboard(LEAGUES[league.key].path, ymd);
        const yParsed = yEvents.map(readGame).filter((g): g is NonNullable<ReturnType<typeof readGame>> => g !== null);
        const yGame = wantsResult
          ? yParsed.find((g) => (pairWanted ? coversAll(g) : coversAny(g)) && g.state === "post") ?? yParsed.find((g) => pairWanted ? coversAll(g) : coversAny(g))
          : yParsed.find((g) => (pairWanted ? coversAll(g) : coversAny(g)) && g.state === "post");
        if (yGame) {
          if (!lastMeeting && yGame.state === "post") lastMeeting = yGame;
          if (!game || (wantsResult && game.state === "pre")) {
            game = yGame;
            date = ymd;
          }
          break;
        }
      } catch {
        // that day's board unavailable; keep walking
      }
    }
  }
  // Pair not on today's board or in the last week: look at the next 7 days so
  // "che vs ars" can name the upcoming fixture instead of only refusing.
  if (!game && pairWanted && !date && !statedDate && !dateFromQuery(query)) {
    try {
      const ymdOf = (t: number) => {
        const d = new Date(t);
        return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
      };
      const upcomingEvents = await scoreboard(LEAGUES[league.key].path, `${ymdOf(Date.now())}-${ymdOf(Date.now() + 7 * 86_400_000)}`);
      const upcomingParsed = upcomingEvents
        .map(readGame)
        .filter((g): g is NonNullable<ReturnType<typeof readGame>> => g !== null);
      const nextMeeting = upcomingParsed.find((g) => coversAll(g) && g.state === "pre");
      if (nextMeeting) game = nextMeeting;
    } catch {
      // range read unavailable — keep the honest refusal path
    }
  }
  // Pair with no game in the short window: fall back to the team's season
  // schedule so "last X vs Y match" resolves to the most recent meeting
  // (which may be weeks or months ago) instead of refusing.
  if (!game && pairWanted && needles.length >= 2) {
    try {
      const teamId = await teamIdForLeague(LEAGUES[league.key].path, needles[0]);
      if (teamId) {
        const body = (await espnJson(`/apis/site/v2/sports/${LEAGUES[league.key].path}/teams/${teamId}/schedule`)) as { events?: EspnEvent[] };
        const sched = (body.events ?? []).map(readScheduleGame).filter((g): g is NonNullable<ReturnType<typeof readGame>> => g !== null);
        const matches = sched.filter((g) => coversAll(g));
        const finished = matches.filter((g) => g.state === "post").sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
        const chosen = finished[0] ?? matches.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")))[0];
        if (chosen) {
          game = chosen;
          if (chosen.date) {
            const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(chosen.date);
            if (m) date = `${m[1]}${m[2]}${m[3]}`;
          }
        }
      }
    } catch {
      // schedule read unavailable — keep the honest refusal path
    }
  }
  if (!game && !teamNeedle) {
    if (wantsResult) {
      // A result question is answered from a finished (or, second-best, a
      // live) game — never from the next scheduled one.
      game = parsed.find((g) => g.state === "post") ?? parsed.find((g) => g.state === "in") ?? undefined;
    } else {
      // Prefer a live game; else a finished one; else the next scheduled.
      game = parsed.find((g) => g.state === "in") ?? parsed.find((g) => g.state === "post") ?? parsed[0];
    }
  }
  if (!game) {
    // League known but no game matches the asked team.
    if (teamNeedle) {
      // For a named pair with no head-to-head anywhere in the search window,
      // the useful honest answer says so and names each side's next fixture.
      const nextForNeedle = pairWanted
        ? parsed.find((g) => coversAny(g) && g.state === "pre") ?? null
        : null;
      const why = pairWanted
        ? `No ${league.label} head-to-head matching both named teams is live today or finished within the last 7 days${nextForNeedle ? `; the next fixture involving either team is ${nextForNeedle.away} @ ${nextForNeedle.home} (${nextForNeedle.detail || nextForNeedle.date || "scheduled"})` : ""} — no score is guessed for a match that is not being played.`
        : `No ${league.label} game matches that team${date ? ` on ${date}` : " today"} — they may not be playing.`;
      return NextResponse.json(
        answer({ verdict: "team_not_playing", league: league.label, date, confidence: 0.6, reason: why, answer: why }),
        { headers: jsonHeaders(120, 1800) },
      );
    }
    // Result question, no finished or live game on the board (everything
    // scheduled): honest refusal instead of a scheduled game posing as a
    // result. The upcoming slate is named so the answer is still useful.
    if (wantsResult) {
      const upcoming = parsed[0] ?? null;
      return NextResponse.json(
        answer({
          verdict: "no_finished_games",
          league: league.label,
          date,
          confidence: 0.7,
          intent_hint: "GAME_RESULT_GENERAL",
          reason: `No finished ${league.label} game to report${date ? ` on ${date}` : " right now"}${upcoming ? ` — the next game is ${upcoming.away} @ ${upcoming.home} (${upcoming.detail || upcoming.date || "scheduled"}), no result exists yet` : ""}.`,
        }),
        { headers: jsonHeaders(120, 1800) },
      );
    }
    game = parsed[0];
  }
  // A scheduled game can only reach here for a SCORE question (or as a
  // team-named match with nothing finished); for a result question that is
  // exactly the failure being fixed — report it honestly instead.
  if (wantsResult && game.state === "pre") {
    return NextResponse.json(
      answer({
        verdict: "no_finished_games",
        league: league.label,
        date,
        confidence: 0.7,
        intent_hint: "GAME_RESULT_GENERAL",
        home_team: game.home,
        away_team: game.away,
        game_time: game.date,
        venue: game.venue,
        reason: `${game.away} @ ${game.home} is scheduled (${game.detail || game.date || "kickoff pending"}) — the game has not been played, so no result exists yet.`,
      }),
      { headers: jsonHeaders(120, 1800) },
    );
  }

  const live = game.state === "in";
  const finished = game.state === "post";
  const scheduled = game.state === "pre";
  const scoreStr = game.homeScore !== null && game.awayScore !== null ? `${game.awayScore}-${game.homeScore}` : null;
  const winner =
    finished && game.homeScore !== null && game.awayScore !== null && game.homeScore !== game.awayScore
      ? game.homeScore > game.awayScore
        ? game.home
        : game.away
      : null;
  const loser = winner ? (winner === game.home ? game.away : game.home) : null;
  const statusText = scheduled ? `scheduled ${game.detail || game.date || ""}`.trim() : game.detail || game.state;

  let ans: string;
  if (scheduled)
    ans = `${game.away} @ ${game.home} — ${league.label} game scheduled for ${game.date?.slice(0, 16).replace("T", " ") ?? game.detail}.${
      lastMeeting && lastMeeting.homeScore !== null && lastMeeting.awayScore !== null
        ? ` The most recent meeting finished ${lastMeeting.away} ${lastMeeting.awayScore}–${lastMeeting.homeScore} ${lastMeeting.home}.`
        : ""
    }`;
  else if (live) ans = `${league.label} live: ${game.away} ${game.awayScore} – ${game.homeScore} ${game.home} (${game.detail}${game.clock ? `, ${game.clock}` : ""}).`;
  else if (finished && winner)
    ans = wantsResult
      ? `Final: ${winner} defeated ${loser}, ${game.awayScore}–${game.homeScore}${game.away === winner ? ` (${game.away} away)` : ""} — ${league.label}.`
      : `No live ${league.label} game right now; most recent meeting: Final: ${winner} defeated ${loser}, ${game.awayScore}–${game.homeScore}${date ? ` (${date.slice(0, 10)})` : ""} — ${league.label}.`;
  else ans = `${game.away} ${game.awayScore ?? "?"} – ${game.homeScore ?? "?"} ${game.home} (${statusText}) — ${league.label}.`;

  return NextResponse.json(
    answer({
      available: true,
      verdict: "ok",
      intent_hint: wantsResult ? "GAME_RESULT_GENERAL" : "SPORTS_SCORE_GENERAL",
      league: league.label,
      date,
      home_team: game.home,
      away_team: game.away,
      home_score: game.homeScore,
      away_score: game.awayScore,
      score: scoreStr,
      status: statusText,
      winner,
      loser,
      game_time: game.date,
      venue: game.venue,
      confidence: finished || live ? 0.96 : 0.8,
      reason: `Read live from ESPN scoreboard for ${league.label}${date ? ` on ${date}` : ""}${teamNeedle ? `, team filter "${teamNeedle}"` : ""}.`,
      answer: ans,
    }),
    { headers: jsonHeaders(15, 120) },
  );
}

// Every execution is recorded in the miner activity log; the response the
// network sees is unchanged whether recording succeeds or fails.
const route = minerRoute({ slug: "nightshift-sports", minerId: 6244, intents: ["SPORTS_SCORE_GENERAL", "GAME_RESULT_GENERAL"] }, handle);
/** The network may ask with any request body shape: POST is the same
 *  receipted GET with the body flattened into query params. */
export const GET = route;
export const POST = postToGet(route);