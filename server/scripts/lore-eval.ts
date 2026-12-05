// Measures how well the GM's rulebook lookup finds answers: twenty questions, each asked as a question and as the few words the
// GM is told to give, against the books indexed by `npm run lore:index`. The right answers are a book and a PDF page, worked out by
// reading the books, so nothing from them is kept here. It runs only where the books have been indexed, so it is not in `npm test`.
//
//   npm run lore:eval

import { defaultLoreDir } from "../src/config.js";
import { LoreIndex, loadLoreBooks } from "../src/game/lore.js";

/** Which book a question's answer is in: a few words of its indexed name. */
const CORE = "6e 2019";
const COMPANION = "Companion";

const QUESTIONS: Array<{ topic: string; question: string; keywords: string; book: string; pages: number[]; answer?: string }> = [
  { topic: "Edge at session start", question: "How many Edge points does a character start a game session with?", keywords: "Edge points start of session", book: CORE, pages: [46], answer: "start a gaming session with edge points" },
  { topic: "critical glitch", question: "What is a critical glitch?", keywords: "critical glitch", book: CORE, pages: [45], answer: "you have rolled a critical glitch" },
  { topic: "Initiative rank", question: "How is a character's Initiative rank worked out?", keywords: "Initiative rank Reaction Intuition", book: CORE, pages: [40], answer: "derived by adding reaction to intuition" },
  { topic: "Not Dead Yet", question: "What does the Not Dead Yet Edge burn do?", keywords: "Not Dead Yet burn Edge", book: CORE, pages: [49], answer: "shuffle off this mortal coil" },
  { topic: "knockdown", question: "When does a character get knocked down?", keywords: "knockdown damage Body", book: CORE, pages: [111], answer: "greater than their body rank" },
  { topic: "Physical monitor", question: "How many boxes does the Physical Condition Monitor have?", keywords: "Physical Condition Monitor boxes", book: CORE, pages: [39], answer: "physical condition monitor has (body/2" },
  { topic: "Crash 2.0", question: "What happened when Renraku's Seattle Arcology went offline?", keywords: "Renraku Seattle Arcology offline", book: CORE, pages: [30], answer: "flagship seattle arcology went completely offline" },
  { topic: "Mr. Johnson", question: "What is a Mr. Johnson?", keywords: "Mr. Johnson", book: CORE, pages: [10], answer: "anonymous employer or corporate agent" },
  { topic: "Overwatch Score", question: "What is the Overwatch Score?", keywords: "Overwatch Score", book: CORE, pages: [192], answer: "overwatch score is" },
  { topic: "Edge per round", question: "How often can a character spend Edge in a round?", keywords: "Edge expenditure per round", book: CORE, pages: [45], answer: "one expenditure of edge per round" },
  { topic: "Composure", question: "What attributes make up Composure?", keywords: "Composure Willpower Charisma", book: CORE, pages: [68] },
  { topic: "Middle lifestyle", question: "How much does a Middle lifestyle cost a month?", keywords: "Middle lifestyle cost month", book: CORE, pages: [244] },
  { topic: "astral projection", question: "What is astral projection?", keywords: "astral projection", book: CORE, pages: [161] },
  { topic: "Teamwork test", question: "How does a Teamwork test work?", keywords: "Teamwork test", book: CORE, pages: [37] },
  { topic: "called shot", question: "How do I aim a called shot?", keywords: "Call a Shot", book: CORE, pages: [42] },
  { topic: "surprise", question: "What happens when someone is surprised at the start of combat?", keywords: "surprise combat", book: CORE, pages: [109] },
  { topic: "life modules", question: "What are life modules in character creation?", keywords: "life modules", book: COMPANION, pages: [28, 31] },
  { topic: "wireless bonus", question: "What is a wireless bonus on gear?", keywords: "wireless bonus", book: CORE, pages: [248] },
  { topic: "resisting Drain", question: "How does a magician resist Drain?", keywords: "resist Drain tradition Willpower", book: CORE, pages: [128] },
  { topic: "grunt Professional Rating", question: "When do grunts run away from a fight?", keywords: "grunts Professional Rating Composure", book: CORE, pages: [204] },
];

const books = await loadLoreBooks(defaultLoreDir());
if (books.length === 0) {
  console.error("No books are indexed. Run npm run lore:index first.");
  process.exit(1);
}
const index = new LoreIndex(books);
const rankOf = (q: string, book: string, pages: number[]) =>
  index.search(q, 10).findIndex((hit) => hit.book.includes(book) && pages.includes(hit.page)) + 1;

const tally = { question: [0, 0], keywords: [0, 0] };
const norm = (t: string) => t.replace(/\s+/g, " ").toLowerCase();
/** Whether the three passages the GM would be handed hold the sentence that answers the question. */
const holds = (q: string, answer: string) => index.search(q, 3).some((hit) => norm(hit.text).includes(answer));
const answered = { question: [0, 0], keywords: [0, 0] };
console.log("Rank of the first result on the right page (- = not in the top ten).\n");
for (const q of QUESTIONS) {
  const ranks = { question: rankOf(q.question, q.book, q.pages), keywords: rankOf(q.keywords, q.book, q.pages) };
  for (const kind of ["question", "keywords"] as const) {
    if (ranks[kind] === 1) tally[kind][0]!++;
    if (ranks[kind] >= 1 && ranks[kind] <= 3) tally[kind][1]!++;
  }
  const show = (r: number) => (r === 0 ? "-" : String(r)).padStart(2);
  let said = "";
  if (q.answer) {
    for (const kind of ["question", "keywords"] as const) {
      const yes = holds(q[kind], q.answer);
      answered[kind][1]!++;
      if (yes) answered[kind][0]!++;
    }
    said = `   answer in the passages: ${holds(q.question, q.answer) ? "yes" : "no "} / ${holds(q.keywords, q.answer) ? "yes" : "no"}`;
  }
  console.log(`  ${q.topic.padEnd(26)} question ${show(ranks.question)}   keywords ${show(ranks.keywords)}${said}`);
}
const n = QUESTIONS.length;
console.log(`\nFirst place: questions ${tally.question[0]}/${n}, keywords ${tally.keywords[0]}/${n}`);
console.log(`Top three:   questions ${tally.question[1]}/${n}, keywords ${tally.keywords[1]}/${n}`);
console.log(`The three passages hold the answer sentence (of the ${answered.question[1]} questions that have one): questions ${answered.question[0]}, keywords ${answered.keywords[0]}`);
