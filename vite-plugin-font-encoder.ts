/**
 * Vite Plugin: Font Encoder
 *
 * Encodes fonts as base64 (compressed) and embeds them in JS code
 *
 * Usage:
 * - Compresses fonts (if not already compressed)
 * - Encodes compressed fonts to base64
 * - Generates JS module with font data
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, basename, extname } from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import type { Plugin } from 'vite';

//
interface FontEncoderOptions {
    /** Font directory to scan */
    fontDir: string;
    /** Output file path for generated font registry */
    outputFile?: string;
    /** Whether to compress fonts (if not already compressed) */
    compress?: boolean;
    /** Font metadata configuration */
    fontConfig?: Record<string, {
        family: string;
        style?: string;
        weight?: string | number;
    }>;
}

/**
 * Read file and encode to base64
 */
async function encodeToBase64(filePath: string): Promise<string> {
    const data = await readFile(filePath);
    return data.toString('base64');
}

/**
 * Compress file using gzip
 */
async function compressFile(inputPath: string, outputPath: string): Promise<void> {
    await mkdir(dirname(outputPath), { recursive: true });

    const readStream = createReadStream(inputPath);
    const writeStream = createWriteStream(outputPath);
    const gzipStream = createGzip({ level: 9 });

    await pipeline(readStream, gzipStream, writeStream);
}

type ParsedFontMetadata = {
    family: string;
    style: string;
    weight: string | number;
};

const FONT_WEIGHTS: Record<string, number> = {
    Thin: 100,
    ExtraLight: 200,
    Light: 300,
    Regular: 400,
    Medium: 500,
    SemiBold: 600,
    Bold: 700,
    ExtraBold: 800,
    Black: 900,
};

/**
 * Generate font metadata from filename.
 * Returns null for unsupported families (e.g. bundled extras) so the registry stays curated.
 */
export function parseFontMetadata(filename: string): ParsedFontMetadata | null {
    const normalized = filename.replace(/\\/g, '/');
    const baseName = basename(normalized, extname(normalized));

    if (baseName.includes('InterVariable')) {
        return {
            family: 'InterVariable',
            style: baseName.includes('Italic') ? 'italic' : 'normal',
            weight: '100 900',
        };
    }

    if (baseName.includes('InterDisplay') || baseName.startsWith('Inter-')) {
        const weightMatch = baseName.match(/(Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold|Black)/);
        return {
            family: baseName.includes('InterDisplay') ? 'InterDisplay' : 'Inter',
            style: baseName.includes('Italic') ? 'italic' : 'normal',
            weight: weightMatch ? FONT_WEIGHTS[weightMatch[1]] ?? 400 : 400,
        };
    }

    // Only encode the single variable Fira Code face; static copies / Nerd Font variants
    // under assets/fonts are intentionally not duplicated into the bundle.
    if (baseName === 'FiraCode-VF' && normalized.includes('/variable/')) {
        return { family: 'Fira Code', style: 'normal', weight: '300 700' };
    }

    return null;
}

/** Split font families so no single chunk exceeds the 2048 kB minify warning. */
export function fontRegistryShardId(key: string, family: string, style?: string | number): string {
    const italic = String(style || "").toLowerCase() === "italic" || /italic/i.test(key);
    if (family === "Fira Code") return "mono";
    if (family === "InterVariable") return "variable";
    if (family === "InterDisplay") return italic ? "display-italic" : "display-roman";
    return italic ? "inter-italic" : "inter-roman";
}

const FONT_REGISTRY_SHARDS = [
    "variable",
    "inter-roman",
    "inter-italic",
    "display-roman",
    "display-italic",
    "mono",
] as const;

type FontRegistryEntry = {
    key: string;
    metadata: {
        base64: string;
        family: string;
        style: string;
        weight: string | number;
        compressed: boolean;
    };
};

function formatFontRegistryObject(entries: FontRegistryEntry[]): string {
    return `export const fontRegistry: Record<string, any> = {
${entries.map(({ key, metadata }) => `    '${key}': {
        base64: '${metadata.base64}',
        family: '${metadata.family}',
        style: '${metadata.style}',
        weight: ${typeof metadata.weight === 'string' ? `'${metadata.weight}'` : metadata.weight},
        compressed: ${metadata.compressed}
    }`).join(',\n')}
};
`;
}

export async function writeFontRegistryShards(
    outputFile: string,
    generatedFonts: FontRegistryEntry[],
): Promise<void> {
    const grouped = new Map<string, FontRegistryEntry[]>();
    for (const id of FONT_REGISTRY_SHARDS) grouped.set(id, []);
    for (const font of generatedFonts) {
        const id = fontRegistryShardId(font.key, font.metadata.family, font.metadata.style);
        const list = grouped.get(id) ?? [];
        list.push(font);
        grouped.set(id, list);
    }

    await mkdir(dirname(outputFile), { recursive: true });
    const dir = dirname(outputFile);
    for (const id of FONT_REGISTRY_SHARDS) {
        const entries = grouped.get(id) || [];
        const shardPath = resolve(dir, `font-registry-${id}.ts`);
        await writeFile(
            shardPath,
            `/**
 * Font Registry shard (${id})
 *
 * Auto-generated by vite-plugin-font-encoder
 * DO NOT EDIT MANUALLY
 */

${formatFontRegistryObject(entries)}`,
            "utf-8",
        );
    }

    await writeFile(
        outputFile,
        `/**
 * Font Registry
 * FIND:font-registry
 *
 * WHY: Dynamic shards keep each CRX chunk under the 2048 kB minify warning.
 * INVARIANT: do not statically import shard files from this barrel.
 */

const loadShard = (loader: () => Promise<{ fontRegistry: Record<string, unknown> }>) => loader();

export const loadFontRegistryShards = async () => {
    const parts = await Promise.all([
        loadShard(() => import("./font-registry-variable")),
        loadShard(() => import("./font-registry-inter-roman")),
        loadShard(() => import("./font-registry-inter-italic")),
        loadShard(() => import("./font-registry-display-roman")),
        loadShard(() => import("./font-registry-display-italic")),
        loadShard(() => import("./font-registry-mono")),
    ]);
    return Object.assign({}, ...parts.map((part) => part.fontRegistry));
};
`,
        "utf-8",
    );
}

/**
 * Vite plugin to encode fonts
 */
export function fontEncoder(options: FontEncoderOptions): Plugin {
    const {
        fontDir,
        outputFile = resolve(fontDir, './src/styles/font-registry.ts'),
        compress = false,
        fontConfig = {}
    } = options;

    let generatedFonts: Array<{
        key: string;
        metadata: {
            base64: string;
            family: string;
            style: string;
            weight: string | number;
            compressed: boolean;
        };
    }> = [];

    return {
        name: 'vite-plugin-font-encoder',
        enforce: 'pre',

        async buildStart() {
            // This will be called during build
            // We'll generate the font registry here
            console.log('[font-encoder] Generating font registry...');

            // Scan font directories
            const fontFiles: string[] = [];

            // Helper to scan directory
            const scanDir = async (dir: string, basePath: string = '') => {
                const { readdir } = await import('node:fs/promises');
                const entries = await readdir(dir, { withFileTypes: true });

                for (const entry of entries) {
                    const fullPath = resolve(dir, entry.name);
                    if (entry.isDirectory()) {
                        await scanDir(fullPath, `${basePath}/${entry.name}`);
                    } else if (entry.isFile() && (entry.name.endsWith('.woff2') || entry.name.endsWith('.woff'))) {
                        fontFiles.push(fullPath);
                    }
                }
            };

            await scanDir(fontDir);

            // Process each font file
            for (const fontPath of fontFiles) {
                const relativePath = fontPath.replace(fontDir + '/', '');
                const metadata = parseFontMetadata(fontPath);
                if (!metadata) continue;

                // Check if custom config exists
                const customConfig = fontConfig[relativePath];
                if (customConfig) {
                    metadata.family = customConfig.family || metadata.family;
                    metadata.style = customConfig.style || metadata.style;
                    metadata.weight = customConfig.weight || metadata.weight;
                }

                // Encode to base64
                let base64: string;
                let isCompressed = false;

                // woff2 files are already compressed, just encode to base64
                // For other formats, we can optionally compress them
                if (fontPath.endsWith('.woff2')) {
                    base64 = await encodeToBase64(fontPath);
                    // woff2 is already compressed, but we'll mark it as needing decompression
                    // using Compression Streams API (though it's actually already decompressed)
                    // Actually, woff2 is already compressed, so we don't need to decompress it
                    isCompressed = false;
                } else if (compress && !fontPath.endsWith('.woff2')) {
                    // Compress non-woff2 files and encode
                    const tempPath = fontPath + '.gz';
                    await compressFile(fontPath, tempPath);
                    base64 = await encodeToBase64(tempPath);
                    isCompressed = true;
                    // Clean up temp file
                    await import('node:fs/promises').then(fs => fs.unlink(tempPath));
                } else {
                    // Just encode without compression
                    base64 = await encodeToBase64(fontPath);
                    isCompressed = false;
                }

                // Create cache key
                const key = relativePath.replace(/[\/\\]/g, '_').replace(/\.(woff2?|gz)$/i, '');

                generatedFonts.push({
                    key,
                    metadata: {
                        base64,
                        family: metadata.family,
                        style: metadata.style,
                        weight: metadata.weight,
                        compressed: isCompressed
                    }
                });
            }

            await writeFontRegistryShards(outputFile, generatedFonts);

            console.log(`[font-encoder] Generated font registry with ${generatedFonts.length} fonts`);
        },

        generateBundle() {
            // Ensure font registry is included in bundle
            // This is handled by the import system
        }
    };
}

