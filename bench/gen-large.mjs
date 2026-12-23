#!/usr/bin/env node
/**
 * Generates a large, deterministic markdown file for the open-time and
 * typing-latency measurements.
 *
 * Deterministic means: same seed and same target size produce the same bytes
 * on every machine and every run, so every measurement is taken against
 * identical input. The script prints a SHA-256 of the output; quote it with
 * the measurements so a reader can tell whether two runs measured the same
 * file.
 *
 * Node built-ins only (fs, path, url, crypto) — no dependencies.
 *
 * Usage:
 *   node bench/gen-large.mjs                      # ~5 MB to bench/generated/
 *   node bench/gen-large.mjs --bytes 1MB          # smaller, for a quick loop
 *   node bench/gen-large.mjs --out /tmp/big.md
 *   node bench/gen-large.mjs --seed other-seed
 *   node bench/gen-large.mjs --help
 *
 * Deliberately NOT included: math blocks, mermaid/vega-lite/plantuml
 * diagrams and images. Those render asynchronously (KaTeX, mermaid 12) or
 * over the network, so including them would fold diagram-render and image-load
 * time into the open-time number and make runs incomparable. The feature
 * document (bench/feature.md) covers them instead.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));

const DEFAULTS = {
    bytes: 5 * 1024 * 1024,
    out: 'generated/large-5mb.md',
    seed: 'anothermd',
};

/**
 * A unique token placed in a plain paragraph at the section boundary nearest
 * the midpoint of the file. The typing test types "in the middle of
 * the 5 MB file"; it can locate this token instead of guessing an offset,
 * which keeps the caret position identical across runs and browsers.
 */
const MIDPOINT_TOKEN = 'BENCHMIDPOINT';

// ---------------------------------------------------------------------------
// Deterministic pseudo-randomness
// ---------------------------------------------------------------------------

/** FNV-1a, to turn a seed string into the uint32 mulberry32 wants. */
function hashSeed(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/**
 * mulberry32: a small, fast, fully deterministic PRNG. Chosen over
 * Math.random() because Math.random() is unseedable, and over a dependency
 * because this is nine lines.
 */
function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ---------------------------------------------------------------------------
// Word pools
// ---------------------------------------------------------------------------

// Ordinary English prose vocabulary, long enough that paragraphs do not read
// as one repeated line.
const WORDS = `the of and to in a is that for it as was with be by on not he
this are or his from at which but have an they one you had word all were we
when your can said there use each she do how their if will up other about out
many then them these so some her would make like him into time has look two
more write go see number no way could people my than first water been call who
oil its now find long down day did get come made may part over new sound take
only little work know place year live me back give most very after thing our
just name good sentence man think say great where help through much before line
right too mean old any same tell boy follow came want show also around form
three small set put end does another well large must big even such because turn
here why ask went men read need land different home us move try kind hand
picture again change off play spell air away animal house point page letter
mother answer found study still learn should world document editor markdown
paragraph heading section render parser cursor buffer keystroke latency frame
window file folder tab preview syntax engine measure baseline median percentile
throughput allocation garbage collector layout reflow repaint selection caret`
    .split(/\s+/)
    .filter(Boolean);

// A small non-ASCII pool, mixed in at a low rate. Real documents contain
// multi-byte UTF-8, and the parser's handling of it is part of what is being
// measured. Rate is low (see NON_ASCII_RATE) so it stays a realistic sprinkle
// rather than a stress test.
const NON_ASCII_WORDS = [
    'naïve', 'café', 'façade', 'Straße', 'jalapeño', 'über', 'résumé',
    'Köln', 'São', 'Ærø', 'mañana', 'déjà', 'crème', 'piñata',
    '日本語', '中文', '한국어', 'Привет', 'Καλημέρα',
];
const NON_ASCII_RATE = 0.02;

const LANGS = ['js', 'ts', 'rust', 'python', 'json', 'bash'];

// ---------------------------------------------------------------------------
// Generators. Every one of these takes the PRNG and returns a markdown string
// with no trailing newline; the caller joins blocks with a blank line.
// ---------------------------------------------------------------------------

function makeHelpers(rand) {
    const int = (min, max) => min + Math.floor(rand() * (max - min + 1));
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const chance = (p) => rand() < p;

    const word = () =>
        chance(NON_ASCII_RATE) ? pick(NON_ASCII_WORDS) : pick(WORDS);

    const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);

    /** A sentence, occasionally carrying one piece of inline markup. */
    const sentence = () => {
        const parts = [];
        const length = int(6, 18);
        for (let i = 0; i < length; i++) parts.push(word());

        // One inline decoration per sentence at most, so emphasis stays
        // plausible rather than confetti.
        if (chance(0.18)) {
            const at = int(0, parts.length - 1);
            const style = pick(['*', '**', '`', 'link']);
            if (style === 'link') {
                parts[at] = `[${parts[at]}](https://example.com/${word()})`;
            } else {
                parts[at] = `${style}${parts[at]}${style}`;
            }
        }

        return `${capitalise(parts.join(' '))}${pick(['.', '.', '.', '.', '?', '!'])}`;
    };

    const paragraph = () => {
        const sentences = [];
        for (let i = 0, n = int(3, 8); i < n; i++) sentences.push(sentence());
        return sentences.join(' ');
    };

    const phrase = (min = 2, max = 7) => {
        const parts = [];
        for (let i = 0, n = int(min, max); i < n; i++) parts.push(word());
        return capitalise(parts.join(' '));
    };

    return { int, pick, chance, word, sentence, paragraph, phrase };
}

function unorderedList(h) {
    const lines = [];
    for (let i = 0, n = h.int(3, 6); i < n; i++) {
        lines.push(`- ${h.phrase(3, 10)}`);
        if (h.chance(0.3)) {
            for (let j = 0, m = h.int(1, 3); j < m; j++) {
                lines.push(`  - ${h.phrase(2, 8)}`);
            }
        }
    }
    return lines.join('\n');
}

function orderedList(h) {
    const lines = [];
    for (let i = 0, n = h.int(3, 6); i < n; i++) {
        lines.push(`${i + 1}. ${h.phrase(3, 10)}`);
    }
    return lines.join('\n');
}

function blockQuote(h) {
    return h
        .paragraph()
        .split(' ')
        .reduce((acc, w) => {
            // Wrap the quote across a few source lines so it is not one
            // very long line.
            const last = acc[acc.length - 1];
            if (last && last.length < 70) acc[acc.length - 1] = `${last} ${w}`;
            else acc.push(w);
            return acc;
        }, [])
        .map((line) => `> ${line}`)
        .join('\n');
}

function codeBlock(h) {
    const lang = h.pick(LANGS);
    const lines = [`\`\`\`${lang}`];

    // Walk a brace depth so the indentation nests the way real code does,
    // rather than jumping about at random.
    let depth = 0;
    for (let i = 0, n = h.int(3, 10); i < n; i++) {
        const indent = '  '.repeat(depth);
        if (depth > 0 && h.chance(0.3)) {
            depth -= 1;
            lines.push(`${'  '.repeat(depth)}}`);
        } else if (depth < 2 && h.chance(0.25)) {
            lines.push(`${indent}function ${h.word()}(${h.word()}) {`);
            depth += 1;
        } else {
            lines.push(`${indent}${h.word()}(${h.word()}, ${h.int(0, 999)});`);
        }
    }
    while (depth > 0) {
        depth -= 1;
        lines.push(`${'  '.repeat(depth)}}`);
    }

    lines.push('```');
    return lines.join('\n');
}

function table(h) {
    const cols = h.int(2, 4);
    const header = [];
    const divider = [];
    for (let c = 0; c < cols; c++) {
        header.push(h.phrase(1, 2));
        divider.push(h.pick(['---', ':---', '---:', ':---:']));
    }
    const rows = [`| ${header.join(' | ')} |`, `| ${divider.join(' | ')} |`];
    for (let r = 0, n = h.int(2, 5); r < n; r++) {
        const cells = [];
        for (let c = 0; c < cols; c++) cells.push(h.phrase(1, 3));
        rows.push(`| ${cells.join(' | ')} |`);
    }
    return rows.join('\n');
}

/**
 * One section: a heading plus a few blocks. Paragraphs dominate, matching the
 * "realistic prose-and-headings mix" the fixture is meant to be.
 */
function section(h, index) {
    const blocks = [];

    // An H1 every 20 sections, then H2s, with the odd H3 subsection.
    if (index % 20 === 0) blocks.push(`# ${h.phrase(2, 5)}`);
    else blocks.push(`## ${h.phrase(2, 6)}`);

    const bodyBlocks = h.int(2, 6);
    for (let i = 0; i < bodyBlocks; i++) {
        const roll = h.chance(0.62)
            ? 'paragraph'
            : h.pick(['unordered', 'ordered', 'quote', 'code', 'table', 'subheading']);

        switch (roll) {
            case 'unordered':
                blocks.push(unorderedList(h));
                break;
            case 'ordered':
                blocks.push(orderedList(h));
                break;
            case 'quote':
                blocks.push(blockQuote(h));
                break;
            case 'code':
                blocks.push(codeBlock(h));
                break;
            case 'table':
                blocks.push(table(h));
                break;
            case 'subheading':
                blocks.push(`### ${h.phrase(2, 5)}`);
                blocks.push(h.paragraph());
                break;
            default:
                blocks.push(h.paragraph());
        }
    }

    return blocks.join('\n\n');
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

/** Accepts a plain byte count, or a count suffixed KB / MB (1024-based). */
function parseSize(value) {
    const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb)?$/i.exec(value.trim());
    if (!match) throw new Error(`--bytes: cannot parse ${JSON.stringify(value)}`);
    const scale = { b: 1, kb: 1024, mb: 1024 * 1024 }[(match[2] || 'b').toLowerCase()];
    const bytes = Math.round(Number(match[1]) * scale);
    if (bytes <= 0) throw new Error('--bytes must be greater than zero');
    return bytes;
}

function parseArgs(argv) {
    const options = { ...DEFAULTS };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') return { help: true };
        const next = () => {
            const value = argv[++i];
            if (value === undefined) throw new Error(`${arg} needs a value`);
            return value;
        };
        switch (arg) {
            case '--bytes': options.bytes = parseSize(next()); break;
            case '--out': options.out = next(); break;
            case '--seed': options.seed = next(); break;
            default: throw new Error(`unknown argument ${JSON.stringify(arg)}`);
        }
    }
    return options;
}

const USAGE = `gen-large.mjs — deterministic large markdown fixture

  --bytes <n>    target size; plain bytes or e.g. 5MB, 512KB (default 5MB)
  --out <path>   output path, relative to bench/ (default ${DEFAULTS.out})
  --seed <text>  PRNG seed (default ${DEFAULTS.seed})
  -h, --help     this message

Same seed + same --bytes => identical bytes. The printed SHA-256 identifies
the file; record it alongside any measurement taken against it.`;

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function generate({ bytes: target, seed }) {
    const rand = mulberry32(hashSeed(seed));
    const h = makeHelpers(rand);

    const header = [
        '---',
        'title: Large benchmark document',
        `generator: bench/gen-large.mjs`,
        `seed: ${seed}`,
        `target_bytes: ${target}`,
        '---',
        '',
        '# Large benchmark document',
        '',
        'Generated deterministically. Do not edit; do not commit. Regenerate with',
        '`node bench/gen-large.mjs`.',
    ].join('\n');

    const chunks = [header];
    let size = Buffer.byteLength(header, 'utf8');
    let midpointPlaced = false;
    let index = 0;

    // Grow section by section until the target is crossed, then stop on that
    // section boundary. The result is a whole number of sections, so the size
    // is a deterministic function of (seed, target) rather than an arbitrary
    // mid-sentence cut.
    while (size < target) {
        // Drop the midpoint anchor in a plain paragraph once past halfway, so
        // the typing test has a stable, findable caret target.
        if (!midpointPlaced && size >= target / 2) {
            const anchor = `${h.paragraph()} ${MIDPOINT_TOKEN} ${h.paragraph()}`;
            chunks.push(anchor);
            size += Buffer.byteLength(anchor, 'utf8') + 2;
            midpointPlaced = true;
        }

        const body = section(h, index++);
        chunks.push(body);
        size += Buffer.byteLength(body, 'utf8') + 2; // + the joining blank line
    }

    // Single trailing newline, LF throughout. os.EOL is deliberately not used:
    // the bytes must not depend on the host platform.
    return { text: `${chunks.join('\n\n')}\n`, sections: index };
}

function main(argv) {
    let options;
    try {
        options = parseArgs(argv);
    } catch (error) {
        console.error(`gen-large.mjs: ${error.message}\n`);
        console.error(USAGE);
        process.exit(2);
    }

    if (options.help) {
        console.log(USAGE);
        return;
    }

    const { text, sections } = generate(options);
    const buffer = Buffer.from(text, 'utf8');

    const outPath = isAbsolute(options.out)
        ? options.out
        : resolve(BENCH_DIR, options.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, buffer);

    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const lines = text.split('\n').length - 1;

    console.log(`wrote     ${outPath}`);
    console.log(`bytes     ${buffer.length} (${(buffer.length / 1024 / 1024).toFixed(2)} MiB)`);
    console.log(`lines     ${lines}`);
    console.log(`sections  ${sections}`);
    console.log(`seed      ${options.seed}`);
    console.log(`sha256    ${sha256}`);
    console.log(`midpoint  search for the token ${MIDPOINT_TOKEN}`);
}

main(process.argv.slice(2));
