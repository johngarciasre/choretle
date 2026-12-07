/**
 * Printable certificate (seasons & awards plan S10, S11).
 *
 * A pure renderer: given the frozen snapshot of a closed season, produce one
 * standalone HTML document with inline print CSS. No PDF library, no external
 * assets, no clock. The season net is the headline number; the lifetime running
 * balance is secondary, because the net is what determines gold/silver/bronze.
 *
 * Every interpolated string is escaped — the household and member names are
 * arbitrary user input.
 */

export interface CertificateData {
  householdName: string;
  memberName: string;
  seasonIndex: number;
  startsOn: string;
  endsOn: string;
  netPoints: number;
  tasksCompleted: number;
  /** Raw award keys: champion, runner_up, third_place, unicorn, participation. */
  awards: string[];
  /** Lifetime running balance, or null when the member has no live membership. */
  runningBalance: number | null;
}

const AWARD_LABELS: Record<string, string> = {
  champion: "Gold — Season Champion",
  runner_up: "Silver — Runner-up",
  third_place: "Bronze — Third Place",
  unicorn: "Unicorn — Most Management Points",
  participation: "Participation",
};

const AWARD_VARIANTS: Record<string, string> = {
  champion: "gold",
  runner_up: "silver",
  third_place: "bronze",
  unicorn: "unicorn",
  participation: "participation",
};

const AWARD_ORDER = ["champion", "runner_up", "third_place", "unicorn", "participation"];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function asText(value: unknown): string {
  return escapeHtml(String(value ?? ""));
}

function orderedAwards(awards: string[]): string[] {
  const unique = Array.from(new Set(awards));
  return [...unique].sort((a, b) => {
    const ai = AWARD_ORDER.indexOf(a);
    const bi = AWARD_ORDER.indexOf(b);
    return (ai === -1 ? AWARD_ORDER.length : ai) - (bi === -1 ? AWARD_ORDER.length : bi);
  });
}

function awardItem(key: string): string {
  const label = AWARD_LABELS[key] ?? key.replace(/_/g, " ");
  const variant = AWARD_VARIANTS[key] ?? "participation";
  return `<li class="award award-${asText(variant)}">${asText(label)}</li>`;
}

export function renderCertificateHtml(data: CertificateData): string {
  const household = asText(data.householdName);
  const member = asText(data.memberName);
  const season = asText(data.seasonIndex);
  const startsOn = asText(data.startsOn);
  const endsOn = asText(data.endsOn);
  const net = asText(data.netPoints);
  const tasks = asText(data.tasksCompleted);
  const awards = orderedAwards(data.awards).map(awardItem).join("");
  // The running balance is optional: a departed member still gets a certificate
  // rendered from the frozen award_results snapshot (S11).
  const balanceLine =
    data.runningBalance == null
      ? ""
      : `    <p class="secondary">Running balance: ${asText(data.runningBalance)} points</p>\n`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Season ${season} certificate — ${member}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #f6f1e7;
    color: #2b2433;
    font-family: Georgia, "Times New Roman", serif;
  }
  .sheet {
    width: 210mm;
    min-height: 297mm;
    margin: 0 auto;
    padding: 22mm 18mm;
    background: #fffdf8;
    border: 12px double #7a5af8;
    display: flex;
    flex-direction: column;
    gap: 18mm;
  }
  .eyebrow {
    margin: 0;
    font-family: "Trebuchet MS", sans-serif;
    font-size: 12pt;
    letter-spacing: 0.24em;
    text-transform: uppercase;
    color: #7a5af8;
  }
  h1 {
    margin: 2mm 0 0;
    font-size: 34pt;
    line-height: 1.1;
  }
  .season {
    margin: 4mm 0 0;
    font-size: 13pt;
    color: #6b6273;
  }
  .score { text-align: center; }
  .score .label {
    margin: 0;
    font-family: "Trebuchet MS", sans-serif;
    font-size: 11pt;
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: #6b6273;
  }
  .headline {
    margin: 3mm 0;
    font-size: 72pt;
    font-weight: 700;
    line-height: 1;
    color: #7a5af8;
  }
  .secondary {
    margin: 0;
    font-size: 15pt;
    color: #2b2433;
  }
  .tasks {
    margin: 2mm 0 0;
    font-size: 13pt;
    color: #6b6273;
  }
  .awards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8mm;
    justify-content: center;
  }
  .award {
    padding: 3mm 6mm;
    border-radius: 999px;
    border: 2px solid currentColor;
    font-family: "Trebuchet MS", sans-serif;
    font-size: 11pt;
    font-weight: 700;
  }
  .award-gold { color: #a97400; background: #fff3c4; }
  .award-silver { color: #555b66; background: #eef1f5; }
  .award-bronze { color: #8a4b1f; background: #f8e3d2; }
  .award-unicorn { color: #7a5af8; background: #f0ecff; }
  .award-participation { color: #2f7d6f; background: #e7f5f0; }
  footer {
    margin-top: auto;
    border-top: 1px solid #d8d0c4;
    padding-top: 4mm;
    font-family: "Trebuchet MS", sans-serif;
    font-size: 10pt;
    color: #6b6273;
  }
  @media print {
    body { background: #ffffff; }
    .sheet {
      width: auto;
      min-height: auto;
      margin: 0;
      padding: 18mm;
      border-color: #7a5af8;
    }
    @page { size: A4 portrait; margin: 0; }
  }
</style>
</head>
<body>
<main class="sheet">
  <header>
    <p class="eyebrow">${household}</p>
    <h1>${member}</h1>
    <p class="season">Season ${season} · ${startsOn} – ${endsOn}</p>
  </header>
  <section class="score">
    <p class="label">Season net points</p>
    <p class="headline">${net}</p>
${balanceLine}    <p class="tasks">${tasks} tasks completed</p>
  </section>
  <ul class="awards">${awards}</ul>
  <footer>Choretle · Season ${season} · ${startsOn} – ${endsOn}</footer>
</main>
</body>
</html>
`;
}
