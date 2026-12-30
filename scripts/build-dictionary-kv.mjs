import { createReadStream } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse";

const sourcePath = path.resolve(process.argv[2] || ".dictionary/ecdict.csv");
const outputDir = path.resolve(process.argv[3] || ".dictionary/kv");
const sourceVersion = new Date().toISOString().slice(0, 10);
const DICTIONARY_PREFIX = "dictionary:ecdict:v1";
const DICTIONARY_REVERSE_PREFIX = "dictionary:ecdict-rev:v1";
const REVERSE_SHARDS = 1024;
const REVERSE_LIMIT = 8;
const bulkFileSize = 100;
const BS = String.fromCharCode(92);
const REVERSE_ALIASES = {
  你好: ["hello", "hi"],
  您好: ["hello"],
  谢谢: ["thank"],
  对不起: ["sorry"],
  再见: ["goodbye"],
  早上好: ["good morning"],
  晚上好: ["good evening"],
  晚安: ["good night"],
};

const POS_TAG_RE = /^\s*(?:\[[^\]]{1,16}\]\s*|[A-Za-z]{1,12}\.\s*)+/;
const PAREN_RE = /[\(（][^()（）]{0,40}[\)）]/g;
const CJK_RE = /[\u3400-\u9fff]/;
const SPLIT_RE = /[，,；;、/|]+/;
const TERM_EDGE_RE = /^[\s。.!！?？:：;；,，、]+|[\s。.!！?？:：;；,，、]+$/g;
const TERM_CHARS_RE = /^[\u3400-\u9fffA-Za-z0-9_\-·]+$/;

const shards = new Map();
for (let first = 97; first <= 122; first += 1) {
  const letter = String.fromCharCode(first);
  shards.set(`${letter}_`, {});
  for (let second = 97; second <= 122; second += 1) {
    shards.set(`${letter}${String.fromCharCode(second)}`, {});
  }
}

const reverse = new Map();

function cleanField(value) {
  const text = String(value || "")
    .split(BS + "r" + BS + "n").join("\n")
    .split(BS + "n").join("\n")
    .split(BS + "r").join("\n")
    .split("\r\n").join("\n")
    .split("\r").join("\n");
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

function normalizeDictionaryKey(value) {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/[.!?]+$/, "")
    .trim();
}

function isDictionaryLookupKey(value) {
  if (!value || value.length > 160 || !/^[a-z]/.test(value) || CJK_RE.test(value)) return false;
  if (value.split(" ").length > 12) return false;
  return /^[a-z0-9][a-z0-9 '&(),./:-]*$/.test(value);
}

function shardName(value) {
  const normalized = value.toLowerCase();
  const second = normalized[1];
  return `${normalized[0]}${second && /[a-z]/.test(second) ? second : "_"}`;
}

function reverseShardName(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String((hash >>> 0) % REVERSE_SHARDS).padStart(4, "0");
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function compactExtras(...values) {
  const extras = values;
  while (extras.length && !extras[extras.length - 1]) extras.pop();
  return extras;
}

function stripLeadingTags(value) {
  let current = value;
  for (let i = 0; i < 4; i += 1) {
    const next = current.replace(POS_TAG_RE, "");
    if (next === current) break;
    current = next;
  }
  return current;
}

function normalizeChineseTerm(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .replace(TERM_EDGE_RE, "")
    .trim();
}

function extractChineseTerms(translation) {
  const results = [];
  const seen = new Set();
  const lines = translation.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex].trim();
    if (!line) continue;
    const isNetwork = line.includes("[网络]");
    const body = stripLeadingTags(line).replace(TERM_EDGE_RE, "").trim();
    if (!body) continue;

    const variants = [body];
    const withoutParens = body.replace(PAREN_RE, "");
    if (withoutParens !== body) variants.push(withoutParens);

    for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
      const segments = variants[variantIndex].split(SPLIT_RE);
      for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
        const segment = stripLeadingTags(segments[segmentIndex])
          .replace(TERM_EDGE_RE, "")
          .trim();
        if (!segment || segment.length > 30 || !CJK_RE.test(segment)) continue;

        const term = normalizeChineseTerm(segment);
        if (!term || term.length > 30 || !CJK_RE.test(term) || !TERM_CHARS_RE.test(term)) continue;

        const aliases = [term];
        if (term.length >= 2 && /[的地得]$/.test(term)) aliases.push(term.slice(0, -1));
        for (const alias of aliases) {
          if (!alias || !TERM_CHARS_RE.test(alias)) continue;
          const dedupeKey = `${alias}|${isNetwork ? 1 : 0}|${lineIndex}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          results.push({
            term: alias,
            isNetwork,
            lineIndex,
            segmentIndex,
            variantIndex,
          });
        }
      }
    }
  }
  return results;
}

function entryRankScore(record, normalizedKey) {
  const number = (name) => {
    const value = Number(record[name]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  const frq = number("frq");
  const bnc = number("bnc");
  const collins = number("collins");
  const oxford = number("oxford");
  const tags = String(record.tag || "")
    .split(/\s+/)
    .filter(Boolean);

  let score = 0;
  if (normalizedKey.includes(" ")) score += 200000;
  if (normalizedKey.length > 14) score += 2000;
  if (frq > 0) score += Math.min(frq, 80000) * 0.02;
  if (bnc > 0) score += Math.min(bnc, 80000) * 0.012;
  score -= collins * 600 + oxford * 1800;
  if (tags.includes("zk")) score -= 900;
  if (tags.includes("gk")) score -= 700;
  if (tags.includes("cet4") || tags.includes("cet6")) score -= 500;
  if (tags.includes("ielts") || tags.includes("toefl")) score -= 350;
  return score;
}

const parser = createReadStream(sourcePath).pipe(
  parse({
    bom: true,
    columns: true,
    relax_column_count: true,
    skip_empty_lines: true,
  }),
);

let processedRows = 0;
for await (const record of parser) {
  processedRows += 1;
  const word = cleanField(record.word);
  const translation = cleanField(record.translation);
  const key = normalizeDictionaryKey(word);
  if (!translation || !isDictionaryLookupKey(key)) continue;

  const shard = shards.get(shardName(key));
  if (!shard) continue;
  const phonetic = cleanField(record.phonetic);
  const extras = compactExtras(
    cleanField(record.definition),
    cleanField(record.exchange),
    cleanField(record.tag),
    positiveInt(record.collins),
    positiveInt(record.oxford),
  );
  // 前 3 项保持与 tyx2000/translator 兼容；后续依次是英文释义、词形变化、考试标签、Collins、Oxford。
  shard[key] = [word, phonetic, translation, ...extras];

  const baseScore = entryRankScore(record, key);
  for (const info of extractChineseTerms(translation)) {
    const score =
      baseScore +
      (info.isNetwork ? 400000 : 0) +
      info.lineIndex * 3000 +
      info.segmentIndex * 400 +
      info.variantIndex * 150;
    let candidates = reverse.get(info.term);
    if (!candidates) {
      candidates = new Map();
      reverse.set(info.term, candidates);
    }
    const previous = candidates.get(key);
    if (previous === undefined || score < previous) candidates.set(key, score);
  }
  if (processedRows % 200000 === 0) {
    console.log(`Processed ${processedRows.toLocaleString()} rows...`);
  }
}

// A few high-frequency Chinese phrases are missing from ECDICT's English headwords
// (for example `hello` only lists 喂/嘿). Add explicit aliases when the English
// entry exists so common lookups rank naturally ahead of rare derived terms.
for (const [term, words] of Object.entries(REVERSE_ALIASES)) {
  let candidates = reverse.get(term);
  if (!candidates) {
    candidates = new Map();
    reverse.set(term, candidates);
  }
  words.forEach((word, index) => {
    const key = normalizeDictionaryKey(word);
    const shard = shards.get(shardName(key));
    if (!shard || !shard[key]) return;
    candidates.set(key, -1000000 + index);
  });
}

const reverseTermCount = reverse.size;
const reverseShardMap = new Map();
for (let index = 0; index < REVERSE_SHARDS; index += 1) {
  reverseShardMap.set(String(index).padStart(4, "0"), {});
}

let reversePairs = 0;
for (const [term, candidates] of reverse) {
  let keys;
  if (candidates.size <= 1) {
    keys = [...candidates.keys()];
  } else {
    keys = [...candidates.entries()]
      .sort((a, b) => {
        if (a[1] !== b[1]) return a[1] - b[1];
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
      })
      .slice(0, REVERSE_LIMIT)
      .map(([key]) => key);
  }
  if (!keys.length) continue;
  reversePairs += keys.length;
  reverseShardMap.get(reverseShardName(term))[term] = keys;
}
reverse.clear();

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

const forwardEntryCount = [...shards.values()].reduce(
  (total, entries) => total + Object.keys(entries).length,
  0,
);

const disabledMetadata = [
  {
    key: `${DICTIONARY_PREFIX}:metadata`,
    value: JSON.stringify({
      ready: false,
      version: sourceVersion,
      entries: forwardEntryCount,
    }),
  },
  {
    key: `${DICTIONARY_REVERSE_PREFIX}:metadata`,
    value: JSON.stringify({
      ready: false,
      version: sourceVersion,
      entries: reverseTermCount,
      pairs: reversePairs,
    }),
  },
];
await writeFile(
  path.join(outputDir, "0000-metadata-disabled.json"),
  JSON.stringify(disabledMetadata),
);

const forwardBulkEntries = [...shards.entries()].map(([name, entries]) => ({
  key: `${DICTIONARY_PREFIX}:shard:${name}`,
  value: JSON.stringify(entries),
}));
for (let index = 0; index < forwardBulkEntries.length; index += bulkFileSize) {
  const fileNumber = String(index / bulkFileSize + 1).padStart(4, "0");
  await writeFile(
    path.join(outputDir, `0100-forward-shards-${fileNumber}.json`),
    JSON.stringify(forwardBulkEntries.slice(index, index + bulkFileSize)),
  );
}

const reverseBulkEntries = [...reverseShardMap.entries()].map(([name, entries]) => ({
  key: `${DICTIONARY_REVERSE_PREFIX}:shard:${name}`,
  value: JSON.stringify(entries),
}));
for (let index = 0; index < reverseBulkEntries.length; index += bulkFileSize) {
  const fileNumber = String(index / bulkFileSize + 1).padStart(4, "0");
  await writeFile(
    path.join(outputDir, `5000-reverse-shards-${fileNumber}.json`),
    JSON.stringify(reverseBulkEntries.slice(index, index + bulkFileSize)),
  );
}

await writeFile(
  path.join(outputDir, "9998-forward-metadata.json"),
  JSON.stringify([
    {
      key: `${DICTIONARY_PREFIX}:metadata`,
      value: JSON.stringify({
        ready: true,
        version: sourceVersion,
        entries: forwardEntryCount,
      }),
    },
  ]),
);
await writeFile(
  path.join(outputDir, "9999-reverse-metadata.json"),
  JSON.stringify([
    {
      key: `${DICTIONARY_REVERSE_PREFIX}:metadata`,
      value: JSON.stringify({
        ready: true,
        version: sourceVersion,
        entries: reverseTermCount,
        pairs: reversePairs,
      }),
    },
  ]),
);

console.log(
  `Prepared ${forwardEntryCount.toLocaleString()} forward entries (${forwardBulkEntries.length} shards) and ` +
    `${reverseTermCount.toLocaleString()} reverse terms / ${reversePairs.toLocaleString()} candidates (${reverseBulkEntries.length} shards).`,
);
