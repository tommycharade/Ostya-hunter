import {
  closedCostMonths,
  type CostConnection,
  type CostMetric,
} from "@/lib/architecture/cloud-cost";

export interface CostQuery {
  connection: string;
  baseline: string;
  comparison: string;
  metric: CostMetric;
  service?: string;
  monthToDate?: boolean;
}

const MONTHS =
  /\b(?:(\d{4})-(0[1-9]|1[0-2])|(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:[ ,]+(\d{4}))?)\b/gi;
const directions =
  /\b(?:change[ds]?|differ(?:ence)?|compar\w*|vs|versus|increas\w*|decreas\w*|ris[ei]\w*|rose|more|less|drivers?|jump\w*|spike\w*|higher|lower|drop\w*|up|down)\b/i;
const relative =
  /\b(?:last|past|previous|prior)\s+(?:(?:two|2)\s+)?(?:(?:full|closed|complete)\s+)?months?\b/i;
const unavailable =
  "I can compare two closed months in the past year. Which months should I use? Try “How much did we spend last month?”";
const serviceAliases = [
  ["ec2", "elastic compute cloud"],
  ["s3", "simple storage service"],
  ["rds", "relational database service"],
  ["lambda", "lambda"],
  ["cloudwatch", "cloudwatch"],
  ["dynamodb", "dynamodb"],
  ["bedrock", "bedrock"],
  ["eks", "elastic kubernetes service"],
  ["cloudfront", "cloudfront"],
  ["ecs", "elastic container service"],
  ["vpc", "virtual private cloud"],
  ["kms", "key management service"],
  ["sqs", "simple queue service"],
  ["sns", "simple notification service"],
  ["ecr", "container registry"],
  ["route53", "route 53"],
  ["cloudtrail", "cloudtrail"],
  ["tax", "tax"],
  ["waf", "aws waf"],
  ["codebuild", "codebuild"],
  ["lightsail", "lightsail"],
  ["glue", "aws glue"],
];

function matchingServices(text: string) {
  const words = new Set(text.match(/[a-z0-9]+/g) ?? []);
  return serviceAliases.filter(
    ([key, name]) => words.has(key) || text.includes(name),
  );
}

// Saved reports and the manual form are local chat actions, never new AWS queries.
export function costChatAction(text: string) {
  const question = text
    .toLowerCase()
    .replace(/(?:^|\s)@cloud-cost-analyst(?![a-z0-9_-])/g, " ")
    .trim();
  if (/(?:^|\s)@/.test(question)) return;
  const mentioned = question !== text.trim().toLowerCase();
  const billing = /\b(?:costs?|spend(?:ing)?|bill(?:ing)?)\b/.test(question);
  if (
    (mentioned || billing || /\bsaved comparisons?\b/.test(question)) &&
    (/\bhistory\b/.test(question) ||
      /\b(?:saved|past|recent|previous)\s+(?:(?:aws|cost|billing)\s+)*(?:comparisons?|reports?)\b/.test(
        question,
      ))
  ) {
    return "history";
  }
  if (
    (mentioned || billing) &&
    /^(?:please )?(?:open|start|create) (?:a |the )?(?:new )?(?:cost )?comparison(?: form)?[.!?]?$/.test(
      question,
    )
  ) {
    return "form";
  }
}

export function isBillingQuestion(text: string) {
  return (
    !/(?:^|\s)@/.test(text) &&
    /\b(?:bill(?:ing)?|costs?|spen[dt]\w*|charges?|expenses?)\b/i.test(text) &&
    (relative.test(text) ||
      directions.test(text) ||
      /\b(?:aws|spen[dt]\w*|bill(?:ing)?|this month|how much)\b/i.test(text) ||
      matchingServices(text.toLowerCase()).length > 0 ||
      Boolean(text.match(MONTHS)))
  );
}

function periods(text: string, now: Date) {
  const closed = closedCostMonths(now);
  if (
    /\b(?:today|yesterday|weeks?|days?|daily|yearly|quarters?|ytd|mtd|(?:this|current|next)\s+month)\b|\d{4}-\d{2}-\d{2}|\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/i.test(
      text,
    )
  )
    return;
  const matches = Array.from(text.matchAll(MONTHS));
  const remainder = text.replace(MONTHS, "");
  if (
    /\b(?:\d{1,2}(?:st|nd|rd|th)?|\d{4})\b/.test(
      remainder.replace(relative, ""),
    ) ||
    matches.length > 2
  )
    return;
  if (!matches.length) {
    if (
      !relative.test(text) &&
      !/\b(?:what changed|month.over.month|cost drivers|bill change)\b/i.test(
        text,
      )
    )
      return;
    return [closed[1].value, closed[0].value];
  }
  if (relative.test(text)) return;
  const selected = matches.map(([, year, number, name, explicit]) => {
    if (year) return closed.find((m) => m.value === year + "-" + number)?.value;
    const match = closed.find(
      (m) =>
        m.label.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase(),
    );
    // An unqualified current month is ambiguous with the oldest closed period.
    if (
      !match ||
      (!explicit && match === closed[11]) ||
      (explicit && match.value.slice(0, 4) !== explicit)
    )
      return;
    return match.value;
  });
  const [a, b] = selected;
  if (!a || (matches.length === 2 && (!b || a === b))) return;
  if (b) return [a, b].sort();
  const previous = closed[closed.findIndex((m) => m.value === a) + 1];
  return previous ? [previous.value, a] : undefined;
}

export function parseCostQuestion(
  text: string,
  connections: CostConnection[] | null,
  now = new Date(),
): CostQuery | { error: string } {
  if (!connections?.length)
    return {
      error:
        connections === null
          ? "Billing access is unavailable for this workspace or role."
          : "Connect an AWS billing account before asking about spend.",
    };
  const question = text
    .replace(/@cloud-cost-analyst\b/gi, "")
    .trim()
    .toLowerCase();
  if (
    question.length > 1500 ||
    /\b(?:workloads?|resources?|instances?|tags?|regions?|projects?|forecast\w*|predict\w*|budget\w*|optim[izs]\w*|savings?|hourly|per.hour|net\s+\w+|blended|usage quantity|linked accounts|all accounts)\b|\b[a-z]{2}-[a-z]+-\d\b|arn:aws:/.test(
      question,
    )
  )
    return {
      error:
        "I can compare account and service charges for closed months. I don’t have that breakdown.",
    };
  const ids: string[] = question.match(/\b\d{12}\b/g) ?? [];
  const aliases = connections.filter((c) => {
    const alias = c.attributes.label.toLowerCase().trim();
    const words = " " + question.replace(/[?,!.]/g, " ") + " ";
    const handle = alias.match(/^p\d+(?=\s)/)?.[0];
    return Boolean(
      alias &&
        (words.includes(" " + alias + " ") ||
          (handle && words.includes(" " + handle + " "))),
    );
  });
  const matched = connections.filter(
    (c) => ids.includes(c.attributes.account) || aliases.includes(c),
  );
  const specified =
    ids.length > 0 ||
    aliases.length > 0 ||
    /\b(?:p\d+|account\s+\S+)\b/.test(
      question.replace(
        /account (?:spend|cost|bill|charges|in|for|last|from)\w*/g,
        "",
      ),
    );
  const candidates = specified ? matched : connections;
  const profiles = question.match(/\bp\d+\b/g) ?? [];
  if (
    candidates.length !== 1 ||
    profiles.some(
      (profile) =>
        candidates[0].attributes.label.toLowerCase().split(" ")[0] !== profile,
    ) ||
    ids.some((id) => id !== candidates[0].attributes.account)
  )
    return {
      error:
        "Which authorised AWS account should I use? Include its billing label in your question.",
    };
  const monthToDate =
    /\b(?:(?:this|current)\s+month|month[ -]to[ -]date|mtd)\b/i.test(question);
  if (
    monthToDate &&
    (question.match(MONTHS) ||
      relative.test(question) ||
      /\b(?:today|yesterday|next|weeks?|days?|daily|years?|yearly|quarters?|ytd|\d{1,4})\b/.test(
        question,
      ))
  ) {
    return { error: unavailable };
  }
  const dates = monthToDate
    ? [closedCostMonths(now)[0].value, now.toISOString().slice(0, 7)]
    : periods(question, now);
  if (!dates) return { error: unavailable };
  const amortized = /\bamorti[sz]ed\b/.test(question);
  if (amortized && /\bunblended\b/.test(question))
    return {
      error: "Choose either amortized or unblended cost for this comparison.",
    };
  const services = matchingServices(question);
  if (services.length > 1)
    return {
      error: "Ask about one service at a time, or compare all services.",
    };
  const [baseline, comparison] = dates;
  return {
    connection: candidates[0].id,
    ...(monthToDate ? { monthToDate: true } : {}),
    baseline,
    comparison,
    metric: amortized ? "AmortizedCost" : "UnblendedCost",
    ...(services.length ? { service: services[0][1] } : {}),
  };
}

export function isZero(value: string) {
  return !/[1-9]/.test(value);
}

// Render from decimal strings. Keep sub-cent changes visible in the summary.
export function chatMoney(value: string, currency: string) {
  const [whole, digits = ""] = value.replace(/^-/, "").split(".");
  const signed = value.startsWith("-") && !isZero(value) ? "−" : "";
  const subcent =
    whole === "0" && !/[1-9]/.test(digits.slice(0, 2)) && !isZero(value);
  const scaled =
    BigInt(whole + digits.padEnd(2, "0").slice(0, 2)) +
    BigInt(Number(digits[2] ?? "0") >= 5 ? 1 : 0);
  const cents = String(scaled).padStart(3, "0");
  const magnitude = subcent
    ? "0." + digits.replace(/0+$/, "")
    : cents.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
      "." +
      cents.slice(-2);
  return signed + magnitude + " " + currency;
}

export function describeMovement(delta: string, currency: string) {
  if (isZero(delta)) return "was unchanged";
  return (
    (delta.startsWith("-") ? "fell" : "rose") +
    " by " +
    chatMoney(delta.replace(/^-/, ""), currency)
  );
}
