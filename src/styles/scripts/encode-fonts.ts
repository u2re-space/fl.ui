#!/usr/bin/env node
/**
 * Font Encoding Utility
 *
 * Standalone script to compress fonts and encode them to base64
 */

import { readFile, mkdir, readdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { parseFontMetadata, writeFontRegistryShards } from '../../../vite-plugin-font-encoder.ts';

interface FontMetadata {
    base64: string;
    family: string;
    style: string;
    weight: string | number;
    compressed: boolean;
}

async function encodeToBase64(filePath: string): Promise<string> {
    const data = await readFile(filePath);
    return data.toString('base64');
}

async function compressFile(inputPath: string, outputPath: string): Promise<void> {
    await mkdir(dirname(outputPath), { recursive: true });
    const readStream = createReadStream(inputPath);
    const writeStream = createWriteStream(outputPath);
    const gzipStream = createGzip({ level: 9 });
    await pipeline(readStream, gzipStream, writeStream);
}

async function scanFontDirectory(dir: string): Promise<string[]> {
    const fontFiles: string[] = [];
    const scanDir = async (currentDir: string) => {
        const entries = await readdir(currentDir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = resolve(currentDir, entry.name);
            if (entry.isDirectory()) {
                await scanDir(fullPath);
            } else if (entry.isFile() && (entry.name.endsWith('.woff2') || entry.name.endsWith('.woff'))) {
                fontFiles.push(fullPath);
            }
        }
    };
    await scanDir(dir);
    return fontFiles;
}

async function encodeFonts(fontDir: string, outputFile: string, compress: boolean = false): Promise<void> {
    console.log(`[font-encoder] Scanning font directory: ${fontDir}`);
    const fontFiles = await scanFontDirectory(fontDir);
    console.log(`[font-encoder] Found ${fontFiles.length} font files`);

    if (fontFiles.length === 0) {
        console.warn('[font-encoder] No font files found!');
        return;
    }

    const generatedFonts: Array<{ key: string; metadata: FontMetadata }> = [];

    for (const fontPath of fontFiles) {
        const relativePath = fontPath.replace(resolve(fontDir) + '/', '');
        const metadata = parseFontMetadata(fontPath);
        if (!metadata) continue;
        console.log(`[font-encoder] Processing: ${relativePath}`);

        let base64: string;
        let isCompressed = false;

        if (fontPath.endsWith('.woff2')) {
            base64 = await encodeToBase64(fontPath);
            isCompressed = false;
        } else if (compress && !fontPath.endsWith('.woff2')) {
            const tempPath = fontPath + '.gz';
            await compressFile(fontPath, tempPath);
            base64 = await encodeToBase64(tempPath);
            isCompressed = true;
            const { unlink } = await import('node:fs/promises');
            await unlink(tempPath);
        } else {
            base64 = await encodeToBase64(fontPath);
            isCompressed = false;
        }

        const key = relativePath.replace(/[\/\\]/g, '_').replace(/\.(woff2?|gz)$/i, '');
        generatedFonts.push({
            key,
            metadata: { base64, family: metadata.family, style: metadata.style, weight: metadata.weight, compressed: isCompressed }
        });
    }

    await writeFontRegistryShards(outputFile, generatedFonts);

    console.log(`[font-encoder] Generated font registry with ${generatedFonts.length} fonts`);
    console.log(`[font-encoder] Output file: ${outputFile}`);
}

const projectRoot = resolve(import.meta.dirname, '../../..');
const fontDir = resolve(projectRoot, './assets/fonts');
const outputFile = resolve(projectRoot, './src/styles/font-registry.ts');
const compress = process.argv.includes('--compress');

encodeFonts(fontDir, outputFile, compress)
    .then(() => {
        console.log('[font-encoder] Done!');
        process.exit(0);
    })
    .catch((error) => {
        console.error('[font-encoder] Error:', error);
        process.exit(1);
    });
