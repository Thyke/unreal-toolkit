// Bundles the extension host code, the dashboard webview script and (with --tests) the unit tests.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

function copyAssets() {
	const media = join(root, 'media');
	mkdirSync(media, { recursive: true });
	cpSync(join(root, 'webview', 'main.css'), join(media, 'main.css'));
	cpSync(join(root, 'webview', 'log.css'), join(media, 'log.css'));

	// The descriptor schemas share their definitions; ship each one self-contained so no cross-file $ref is needed.
	const schemas = join(root, 'schemas');
	const shared = JSON.parse(readFileSync(join(schemas, 'descriptor-common.schema.json'), 'utf8')).definitions;
	mkdirSync(join(media, 'schemas'), { recursive: true });
	for (const name of ['uproject', 'uplugin']) {
		const text = readFileSync(join(schemas, `${name}.schema.json`), 'utf8').replaceAll('descriptor-common.schema.json#', '#');
		writeFileSync(join(media, 'schemas', `${name}.schema.json`), JSON.stringify({ ...JSON.parse(text), definitions: shared }));
	}
	const codicons = join(root, 'node_modules', '@vscode', 'codicons', 'dist');
	cpSync(join(codicons, 'codicon.css'), join(media, 'codicon.css'));
	cpSync(join(codicons, 'codicon.ttf'), join(media, 'codicon.ttf'));
}

const common = {
	bundle: true,
	minify: production,
	sourcemap: !production,
	logLevel: 'info',
};

const extension = {
	...common,
	entryPoints: [join(root, 'src', 'extension.ts')],
	outfile: join(root, 'dist', 'extension.js'),
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	external: ['vscode'],
};

const webview = {
	...common,
	entryPoints: [join(root, 'webview', 'main.ts'), join(root, 'webview', 'log.ts')],
	outdir: join(root, 'media'),
	platform: 'browser',
	format: 'iife',
	target: 'es2022',
};

if (tests) {
	const outdir = join(root, 'dist-test');
	rmSync(outdir, { recursive: true, force: true });
	const entryPoints = readdirSync(join(root, 'test'))
		.filter((f) => f.endsWith('.test.ts'))
		.map((f) => join(root, 'test', f));
	await esbuild.build({
		...common,
		sourcemap: true,
		entryPoints,
		outdir,
		platform: 'node',
		format: 'cjs',
		target: 'node18',
		outExtension: { '.js': '.cjs' },
	});
} else if (process.argv.includes('--integration')) {
	await esbuild.build({
		...common,
		sourcemap: true,
		entryPoints: [join(root, 'test', 'integration', 'suite.ts')],
		outfile: join(root, '.vscode-test', 'suite.cjs'),
		platform: 'node',
		format: 'cjs',
		target: 'node18',
		external: ['vscode'],
	});
} else if (watch) {
	copyAssets();
	const contexts = await Promise.all([esbuild.context(extension), esbuild.context(webview)]);
	await Promise.all(contexts.map((c) => c.watch()));
} else {
	copyAssets();
	if (production) {
		// Source maps left over from a development build must not end up in the package.
		rmSync(join(root, 'media', 'main.js.map'), { force: true });
		rmSync(join(root, 'media', 'log.js.map'), { force: true });
		rmSync(join(root, 'dist', 'extension.js.map'), { force: true });
	}
	await Promise.all([esbuild.build(extension), esbuild.build(webview)]);
}
