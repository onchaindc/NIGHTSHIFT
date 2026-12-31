/**
 * Turn a plain question from the Answer Board into the named fields the
 * Terminal's guided form expects. Intents such as TVL_LOOKUP_GENERAL take
 * required params (`protocol`), not a free-text question — without this the
 * "Open in Terminal" hand-off lands on empty required fields.
 *
 * Values are extracted only when the question actually names them. A field
 * that cannot be extracted is left out, so the person fills it in rather than
 * the Terminal sending a guessed value to a paid miner.
 */

function clean(value: string): string {
  return value
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .replace(/[?.!,;:]+$/g, "")
    .trim();
}

function sportsGame(q: string): string | null {
  const pair = /\b([a-z][a-z .'-]{2,28}?)\s+(?:vs\.?|against)\s+([a-z][a-z .'-]{2,28}?)(?=\s+(?:score|result|game|tickets|live)\b|\?|$)/i.exec(q);
  if (pair) {
    const left = pair[1].trim().replace(/\b(?:the|a|an|what|who|when|where)\b/gi, "").trim();
    const right = pair[2].trim().replace(/\b(?:score|result|game|last|latest|final|today|tonight)\b/gi, "").trim();
    if (left && right) return `${left} vs ${right}`;
  }
  const after = /\b(?:score|result|game)\s+(?:of|for)\s+(.+?)(?:\?|$)/i.exec(q);
  let candidate = after?.[1] ?? q;
  if (!after) {
    candidate = q
      .replace(/^.*?\b(?:what(?:'s|’s| is| was)|how did|show(?: me)?|get(?: me)?|give(?: me)?|tell me)\b/i, " ")
      .replace(/['’]s\b/g, " ")
      .replace(/\b(?:last|latest|current|final|recent|most recent|score|result|game|play|playing|today|tonight)\b/gi, " ");
  }
  const game = clean(candidate.replace(/\s+/g, " "));
  return game && game.length <= 80 ? game : null;
}

function tvlProtocol(q: string): string | null {
  const after = /\b(?:tvl|total value locked)\s+(?:of|for|in)\s+(.+?)(?:\?|$|\b(?:right now|today|now)\b)/i.exec(q);
  if (after) return clean(after[1]);
  const bare = /^\s*([a-z0-9 .&'-]{2,40}?)\s+(?:tvl|total value locked)\s*$/i.exec(q);
  if (bare) return clean(bare[1]);
  return null;
}

function companyName(q: string): string | null {
  const quoted = /["'“”‘’]([^"'“”‘’]{2,80})["'“”‘’]/.exec(q);
  if (quoted) return clean(quoted[1]);
  const registered = /\b(?:is|was)\s+(?:the\s+)?([^?!.,;]{2,80}?)\s+(?:registered|incorporated|listed)\b/i.exec(q);
  if (registered) return clean(registered[1]);
  const lookup = /\b(?:registry\s+)?(?:lookup|look up|search|check)\s+(?:the\s+)?(?:company\s+|firm\s+)?(?:for\s+)?([^?!.,;]{2,80}?)(?:\s+(?:in|on|against|with)\b|[?!.]|$)/i.exec(q);
  if (lookup) return clean(lookup[1]);
  return null;
}

function jurisdiction(q: string): string | null {
  if (/\b(?:uk|u\.k\.|united kingdom|companies house|england|scotland|wales)\b/i.test(q)) return "United Kingdom";
  if (/\b(?:australia|australian|asic)\b/i.test(q)) return "Australia";
  if (/\b(?:us|u\.s\.|usa|united states|sec|edgar)\b/i.test(q)) return "United States";
  if (/\b(?:ireland|irish)\b/i.test(q)) return "Ireland";
  if (/\b(?:canada|canadian)\b/i.test(q)) return "Canada";
  return null;
}

function ipOrDomain(q: string): string | null {
  const v4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(q);
  if (v4 && v4[1].split(".").every((part) => Number(part) <= 255)) return v4[1];
  const v6 = /\b((?:[0-9a-f]{1,4}:){2,}[0-9a-f:]+)\b/i.exec(q);
  if (v6) return v6[1];
  const host = /\b([a-z0-9][a-z0-9-]{1,61}\.[a-z]{2,24})\b/i.exec(q);
  if (host && !/^\d/.test(host[1])) return host[1].toLowerCase();
  return null;
}

function academicQuery(q: string): string | null {
  const topic = clean(
    q
      .replace(/^(find|search( for)?|look up|show(?: me)?|get|give(?: me)?)\s+(me\s+)?(peer[- ]reviewed\s+)?(academic\s+)?(research\s+)?(papers?|articles?|publications?|studies|literature)\s*(about|on|for|regarding|related to)?\s*/i, "")
      .replace(/\b(?:published|from)\s+(?:in\s+)?(?:the\s+)?(?:last\s+)?\d+\s*years?\s*$/i, "")
      .replace(/\s+/g, " "),
  );
  return topic || null;
}

export function prefillParams(intent: string | null | undefined, question: string | null | undefined): Record<string, string> {
  const q = (question ?? "").trim();
  if (!q || !intent) return {};
  switch (intent.toUpperCase()) {
    case "SPORTS_SCORE_GENERAL":
    case "GAME_RESULT_GENERAL": {
      const game = sportsGame(q);
      return game ? { game } : {};
    }
    case "TVL_LOOKUP_GENERAL": {
      const protocol = tvlProtocol(q);
      return protocol ? { protocol } : {};
    }
    case "CORPORATE_REGISTRY_LOOKUP_GENERAL": {
      const company = companyName(q);
      const where = jurisdiction(q);
      const out: Record<string, string> = {};
      if (company) out.company = company;
      if (where) out.jurisdiction = where;
      return out;
    }
    case "IP_GEOLOCATION_GENERAL": {
      const target = ipOrDomain(q);
      return target ? { ip: target } : {};
    }
    case "ACADEMIC_SEARCH_GENERAL": {
      const query = academicQuery(q);
      return query ? { query } : {};
    }
    default:
      return {};
  }
}
