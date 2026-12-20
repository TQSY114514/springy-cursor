// Unit tests for patching.js. The module is deliberately pure Node (no vscode
// import), so the whole patch/unpatch cycle can be exercised against a throwaway
// app directory instead of a real VS Code install.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const patching = require('../patching');

const REL = 'vs/code/electron-browser/workbench/workbench.html';
const SCRIPT_BODY = `// ${patching.SENTINEL}\nvar runtime = true;`;
const UPDATED_SCRIPT_BODY = `// ${patching.SENTINEL}\nvar runtime = "updated";`;

const SAMPLE_HTML = `<!DOCTYPE html>
<html>
<head>
\t<meta charset="utf-8" />
\t<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'" />
\t<script src="workbench.js"></script>
</head>
<body>
\t<div class="monaco-workbench"></div>
</body>
</html>
`;

function withStateDir(fn) {
	const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-state-'));
	const prev = process.env.SPRINGY_STATE_DIR;
	process.env.SPRINGY_STATE_DIR = stateDir;
	try {
		return fn(stateDir);
	} finally {
		if (prev === undefined) delete process.env.SPRINGY_STATE_DIR;
		else process.env.SPRINGY_STATE_DIR = prev;
		fs.rmSync(stateDir, { recursive: true, force: true });
	}
}

function makeApp(html = SAMPLE_HTML, indent = '\t') {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-patching-'));
	const app = path.join(root, 'app');
	const wbDir = path.join(app, 'out', 'vs', 'code', 'electron-browser', 'workbench');
	fs.mkdirSync(wbDir, { recursive: true });
	const wbPath = path.join(wbDir, 'workbench.html');
	fs.writeFileSync(wbPath, html);

	const productPath = path.join(app, 'product.json');
	fs.writeFileSync(
		productPath,
		JSON.stringify({ version: 'test', checksums: { [REL]: patching.hashOf(wbPath), 'vs/workbench/workbench.desktop.main.js': 'UNCHANGED' } }, null, indent)
	);
	return { root, app, wbPath, productPath };
}

function readProduct(app) {
	return JSON.parse(fs.readFileSync(path.join(app, 'product.json'), 'utf8'));
}

function samePhysicalPath(a, b) {
	return fs.realpathSync.native(a) === fs.realpathSync.native(b);
}

test('patch writes external script, preserves CSP, and syncs checksum', () => {
	withStateDir(() => {
		const { app, wbPath, productPath } = makeApp();
		const before = patching.hashOf(wbPath);

		const result = patching.patch(app, SCRIPT_BODY);

		assert.strictEqual(result, 'patched');
		const html = fs.readFileSync(wbPath, 'utf8');
		assert.ok(html.includes(patching.START), 'start marker');
		assert.ok(html.includes(patching.END), 'end marker');
		assert.ok(html.includes(patching.EXTERNAL_TAG), 'external script tag');
		assert.ok(html.indexOf(patching.START) < html.indexOf('</body>'), 'block sits before </body>');
		assert.ok(html.includes('Content-Security-Policy'), 'CSP meta preserved');
		assert.ok(html.includes('<div class="monaco-workbench"></div>'), 'rest of the body untouched');

		const scriptFile = patching.scriptPathFor(wbPath);
		assert.ok(fs.existsSync(scriptFile), 'external script written');
		assert.strictEqual(fs.readFileSync(scriptFile, 'utf8'), SCRIPT_BODY, 'script content matches');

		const product = JSON.parse(fs.readFileSync(productPath, 'utf8'));
		assert.notStrictEqual(product.checksums[REL], before, 'checksum updated');
		assert.strictEqual(product.checksums[REL], patching.hashOf(wbPath), 'checksum matches the patched file');
		assert.strictEqual(product.checksums['vs/workbench/workbench.desktop.main.js'], 'UNCHANGED', 'other entries untouched');

		assert.ok(fs.existsSync(wbPath + patching.PRISTINE_SUFFIX), 'pristine backup created');
		assert.strictEqual(fs.readFileSync(wbPath + patching.PRISTINE_SUFFIX, 'utf8'), SAMPLE_HTML, 'backup is the original');
	});
});

test('patch is idempotent', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const first = fs.readFileSync(wbPath, 'utf8');

		assert.strictEqual(patching.patch(app, SCRIPT_BODY), 'unchanged');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), first);
		assert.strictEqual(first.split(patching.START).length - 1, 1, 'exactly one block');
	});
});

test('updating only script text leaves workbench.html and product.json untouched', () => {
	withStateDir(() => {
		const { app, wbPath, productPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const htmlBefore = fs.readFileSync(wbPath, 'utf8');
		const productBefore = fs.readFileSync(productPath, 'utf8');

		const res = patching.patch(app, UPDATED_SCRIPT_BODY);

		assert.strictEqual(res, 'patched');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), htmlBefore, 'workbench.html unchanged');
		assert.strictEqual(fs.readFileSync(productPath, 'utf8'), productBefore, 'product.json unchanged');
		assert.strictEqual(fs.readFileSync(patching.scriptPathFor(wbPath), 'utf8'), UPDATED_SCRIPT_BODY, 'script updated');
	});
});

test('legacy inline patch migrates to external script and restores CSP from pristine backup', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		fs.writeFileSync(patching.pristinePath(wbPath), SAMPLE_HTML);
		const legacyHtml = SAMPLE_HTML
			.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '')
			.replace('</body>', `${patching.START}\n<script>// ${patching.SENTINEL}\nvar old = 1;</script>\n${patching.END}\n</body>`);
		fs.writeFileSync(wbPath, legacyHtml);
		assert.ok(!fs.readFileSync(wbPath, 'utf8').includes('Content-Security-Policy'));
		assert.strictEqual(patching.isPatched(app), true, 'legacy inline patch recognized');

		assert.strictEqual(patching.patch(app, SCRIPT_BODY), 'patched');
		const migrated = fs.readFileSync(wbPath, 'utf8');
		assert.ok(migrated.includes('Content-Security-Policy'), 'CSP restored during migration');
		assert.ok(migrated.includes(patching.EXTERNAL_TAG), 'switched to external tag');
		assert.ok(!migrated.includes('var old = 1;'), 'legacy inline script removed');
		assert.ok(fs.existsSync(patching.scriptPathFor(wbPath)), 'external script created');
	});
});

test('unpatch restores original bytes, deletes external script, and re-syncs checksum', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		const originalHash = patching.hashOf(wbPath);
		patching.patch(app, SCRIPT_BODY);
		assert.ok(fs.existsSync(patching.scriptPathFor(wbPath)));

		patching.unpatch(app);

		assert.ok(!fs.existsSync(patching.scriptPathFor(wbPath)), 'external script deleted');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), SAMPLE_HTML, 'byte-for-byte original');
		assert.strictEqual(patching.hashOf(wbPath), originalHash);
		assert.strictEqual(readProduct(app).checksums[REL], originalHash, 'checksum back to the original');
		assert.ok(!patching.isPatched(app));
	});
});

test('syncChecksum preserves product.json 2-space indentation', () => {
	withStateDir(() => {
		const { app, productPath } = makeApp(SAMPLE_HTML, 2);
		patching.patch(app, SCRIPT_BODY);
		const text = fs.readFileSync(productPath, 'utf8');
		assert.ok(text.includes('\n  "version": "test"'), '2-space indent kept');
		assert.ok(!text.includes('\t'), 'tabs not introduced');
	});
});

test('isPatched reflects both HTML marker and external script existence', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		assert.strictEqual(patching.isPatched(app), false);
		patching.patch(app, SCRIPT_BODY);
		assert.strictEqual(patching.isPatched(app), true);

		fs.unlinkSync(patching.scriptPathFor(wbPath));
		assert.strictEqual(patching.isPatched(app), false, 'missing external script treated as unpatched');

		patching.patch(app, SCRIPT_BODY);
		fs.writeFileSync(wbPath, SAMPLE_HTML);
		assert.strictEqual(patching.isPatched(app), false);
	});
});

test('foreign inline scripts survive, ours do not', () => {
	withStateDir(() => {
		const foreign = '<script>/* someone else */ var keep = 1;</script>';
		const legacy = `<script>// ${patching.SENTINEL}\nvar ours = 1;</script>`;
		const html = SAMPLE_HTML.replace('</body>', `${foreign}${legacy}</body>`);
		const { app, wbPath } = makeApp(html);

		patching.unpatch(app);
		const out = fs.readFileSync(wbPath, 'utf8');

		assert.ok(out.includes('var keep = 1'), 'foreign script kept');
		assert.ok(!out.includes(patching.SENTINEL), 'our legacy script removed');
	});
});

test('patch reports unavailable when there is no workbench.html', () => {
	withStateDir(() => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-empty-'));
		const app = path.join(root, 'app');
		fs.mkdirSync(app, { recursive: true });
		assert.strictEqual(patching.patch(app, SCRIPT_BODY), 'unavailable');
		assert.strictEqual(patching.unpatch(app), 'unavailable');
		assert.strictEqual(patching.syncChecksum(app), 'unavailable');
	});
});

test('removePristine deletes the backup', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const backup = wbPath + patching.PRISTINE_SUFFIX;
		assert.ok(fs.existsSync(backup));
		patching.removePristine(app);
		assert.ok(!fs.existsSync(backup));
	});
});

test('appRootFromExecPath finds Windows hash, macOS .app, Helper, and Linux bin layouts', () => {
	// Windows hash dir
	const winInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-win-'));
	const winApp = path.join(winInstall, 'c4453f8ea4', 'resources', 'app');
	fs.mkdirSync(winApp, { recursive: true });
	fs.writeFileSync(path.join(winApp, 'product.json'), '{}');
	fs.writeFileSync(path.join(winInstall, 'Code.exe'), '');
	assert.ok(samePhysicalPath(patching.appRootFromExecPath(path.join(winInstall, 'Code.exe')), winApp));

	// macOS .app/Contents/MacOS/Electron and Frameworks helper
	const macInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-mac-'));
	const contentsDir = path.join(macInstall, 'Visual Studio Code.app', 'Contents');
	const macApp = path.join(contentsDir, 'Resources', 'app');
	const macExe = path.join(contentsDir, 'MacOS', 'Electron');
	const macHelper = path.join(contentsDir, 'Frameworks', 'Code Helper.app', 'Contents', 'MacOS', 'Code Helper');
	fs.mkdirSync(macApp, { recursive: true });
	fs.mkdirSync(path.dirname(macExe), { recursive: true });
	fs.mkdirSync(path.dirname(macHelper), { recursive: true });
	fs.writeFileSync(path.join(macApp, 'product.json'), '{}');
	fs.writeFileSync(macExe, '');
	fs.writeFileSync(macHelper, '');
	assert.ok(samePhysicalPath(patching.appRootFromExecPath(macExe), macApp));
	assert.ok(samePhysicalPath(patching.appRootFromExecPath(macHelper), macApp));

	// Linux bin/code
	const linuxInstall = fs.mkdtempSync(path.join(os.tmpdir(), 'springy-linux-'));
	const linuxApp = path.join(linuxInstall, 'resources', 'app');
	const linuxBin = path.join(linuxInstall, 'bin', 'code');
	fs.mkdirSync(linuxApp, { recursive: true });
	fs.mkdirSync(path.dirname(linuxBin), { recursive: true });
	fs.writeFileSync(path.join(linuxApp, 'product.json'), '{}');
	fs.writeFileSync(linuxBin, '');
	assert.ok(samePhysicalPath(patching.appRootFromExecPath(linuxBin), linuxApp));

	assert.strictEqual(patching.appRootFromExecPath(path.join(winInstall, 'missing', 'Code.exe')), null);
	assert.strictEqual(patching.appRootFromExecPath(''), null);
});

test('state file lifecycle and uninstall.js fallback cleanup', () => {
	withStateDir((stateDir) => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		assert.strictEqual(patching.loadRecordedAppRoot(), path.resolve(app));
		assert.ok(fs.existsSync(patching.stateFileFor()));

		execFileSync(process.execPath, [path.join(__dirname, '..', 'uninstall.js')], {
			env: { ...process.env, SPRINGY_STATE_DIR: stateDir, SPRINGY_APP_ROOT: '' },
		});

		assert.strictEqual(patching.isPatched(app), false, 'unpatched via state file fallback');
		assert.ok(!fs.existsSync(patching.scriptPathFor(wbPath)), 'external script cleaned up');
		assert.ok(!fs.existsSync(patching.pristinePath(wbPath)), 'pristine backup cleaned up');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), SAMPLE_HTML, 'original bytes restored');
		assert.strictEqual(patching.loadRecordedAppRoot(), null, 'state entry removed');
		assert.ok(!fs.existsSync(stateDir), 'empty state directory removed');
	});
});

test('flush-safe layout: electron-sandbox installs are patched too', () => {
	withStateDir(() => {
		const { app } = makeApp();
		const sandboxDir = path.join(app, 'out', 'vs', 'code', 'electron-sandbox', 'workbench');
		fs.mkdirSync(sandboxDir, { recursive: true });
		const sandboxPath = path.join(sandboxDir, 'workbench.html');
		fs.writeFileSync(sandboxPath, SAMPLE_HTML);

		patching.patch(app, SCRIPT_BODY);
		assert.ok(fs.readFileSync(sandboxPath, 'utf8').includes(patching.EXTERNAL_TAG), 'sandbox layout patched');
		assert.ok(fs.existsSync(patching.scriptPathFor(sandboxPath)), 'sandbox script written');
	});
});

test('patch keeps the sentinel even when the caller forgets it', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		assert.strictEqual(patching.patch(app, 'var bare = 1;'), 'patched');
		const scriptBody = fs.readFileSync(patching.scriptPathFor(wbPath), 'utf8');
		assert.ok(scriptBody.includes(patching.SENTINEL), 'sentinel added by patch()');
		assert.ok(patching.isPatched(app), 'isPatched sees it');
		patching.unpatch(app);
		assert.ok(!fs.existsSync(patching.scriptPathFor(wbPath)), 'script removed on unpatch');
		assert.ok(!fs.readFileSync(wbPath, 'utf8').includes(patching.START), 'marker removed on unpatch');
	});
});

test('updating script on already-external patch preserves third-party HTML modifications', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const patchedHtml = fs.readFileSync(wbPath, 'utf8');
		const modifiedHtml = patchedHtml.replace('<div class="monaco-workbench"></div>', '<div class="monaco-workbench" data-other="keep"></div>');
		fs.writeFileSync(wbPath, modifiedHtml);

		const res = patching.patch(app, UPDATED_SCRIPT_BODY);

		assert.strictEqual(res, 'patched');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), modifiedHtml, 'third-party HTML edit preserved');
		assert.strictEqual(fs.readFileSync(patching.scriptPathFor(wbPath), 'utf8'), UPDATED_SCRIPT_BODY, 'sidecar updated');
	});
});

test('isPatched requires every workbench candidate to be patched', () => {
	withStateDir(() => {
		const { app } = makeApp();
		const sandboxDir = path.join(app, 'out', 'vs', 'code', 'electron-sandbox', 'workbench');
		fs.mkdirSync(sandboxDir, { recursive: true });
		const sandboxPath = path.join(sandboxDir, 'workbench.html');
		fs.writeFileSync(sandboxPath, SAMPLE_HTML);

		patching.patch(app, SCRIPT_BODY);
		assert.strictEqual(patching.isPatched(app), true, 'both candidates patched');

		fs.writeFileSync(sandboxPath, SAMPLE_HTML);
		assert.strictEqual(patching.isPatched(app), false, 'partially unpatched install returns false');

		patching.patch(app, SCRIPT_BODY);
		assert.strictEqual(patching.isPatched(app), true, 're-patched install returns true');
	});
});

test('patch refuses to overwrite a foreign springy-cursor.js lacking the sentinel', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		const foreignScript = '/* THIRD PARTY SCRIPT - NOT OURS */';
		fs.writeFileSync(patching.scriptPathFor(wbPath), foreignScript);

		const res = patching.patch(app, SCRIPT_BODY);

		assert.strictEqual(res, 'unwritable', 'refuses to clobber foreign sidecar');
		assert.strictEqual(fs.readFileSync(patching.scriptPathFor(wbPath), 'utf8'), foreignScript, 'foreign script untouched');
		assert.strictEqual(fs.readFileSync(wbPath, 'utf8'), SAMPLE_HTML, 'workbench.html untouched');
	});
});

test('unpatch does not delete a foreign springy-cursor.js lacking the sentinel', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		const foreignScript = '/* someone else owns this file */';
		fs.writeFileSync(patching.scriptPathFor(wbPath), foreignScript);

		patching.unpatch(app);

		assert.strictEqual(fs.readFileSync(patching.scriptPathFor(wbPath), 'utf8'), foreignScript, 'foreign script untouched');
	});
});

test('state directory isolates entries in separate files per owner key', () => {
	withStateDir((stateDir) => {
		const appA = makeApp().app;
		const appB = makeApp().app;
		const ownerA = path.resolve('/ext/vscode/extensions');
		const ownerB = path.resolve('/ext/cursor/extensions');

		patching.recordAppRoot(appA, ownerA);
		patching.recordAppRoot(appB, ownerB);

		assert.notStrictEqual(patching.stateFileFor(ownerA), patching.stateFileFor(ownerB), 'distinct state files');
		assert.strictEqual(patching.loadRecordedAppRoot(ownerA), path.resolve(appA));
		assert.strictEqual(patching.loadRecordedAppRoot(ownerB), path.resolve(appB));

		patching.forgetAppRoot(appA, ownerA);
		assert.strictEqual(patching.loadRecordedAppRoot(ownerA), null, 'ownerA entry removed');
		assert.strictEqual(patching.loadRecordedAppRoot(ownerB), path.resolve(appB), 'ownerB entry preserved');
		assert.ok(fs.existsSync(stateDir), 'state dir kept while ownerB remains');

		patching.forgetAppRoot(appB, ownerB);
		assert.ok(!fs.existsSync(stateDir), 'empty state dir cleaned up');
	});
});

test('patch returns unwritable without throwing when workbench.html cannot be read (cross-platform)', () => {
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		// Replace workbench.html with a directory so readFileSync fails with EISDIR on every OS.
		fs.unlinkSync(wbPath);
		fs.mkdirSync(wbPath);

		assert.strictEqual(patching.patch(app, SCRIPT_BODY), 'unwritable');
	});
});

test('uninstall.js keeps pristine backup and state entry on EISDIR failure (cross-platform)', () => {
	withStateDir((stateDir) => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const backup = patching.pristinePath(wbPath);
		assert.ok(fs.existsSync(backup));
		assert.strictEqual(patching.loadRecordedAppRoot(), path.resolve(app));

		// Replace workbench.html with a directory so unpatch fails on every OS including Windows.
		fs.unlinkSync(wbPath);
		fs.mkdirSync(wbPath);

		execFileSync(process.execPath, [path.join(__dirname, '..', 'uninstall.js')], {
			env: { ...process.env, SPRINGY_STATE_DIR: stateDir, SPRINGY_APP_ROOT: '' },
		});

		assert.ok(fs.existsSync(backup), 'pristine backup retained on read failure');
		assert.strictEqual(patching.loadRecordedAppRoot(), path.resolve(app), 'state entry retained on read failure');
	});
});

test('patch returns unwritable without throwing when ensurePristine cannot write (POSIX)', (t) => {
	if (process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)) {
		t.skip('chmod read-only test requires non-root POSIX');
		return;
	}
	withStateDir(() => {
		const { app, wbPath } = makeApp();
		const wbDir = path.dirname(wbPath);
		fs.chmodSync(wbDir, 0o555);
		try {
			assert.strictEqual(patching.patch(app, SCRIPT_BODY), 'unwritable');
		} finally {
			fs.chmodSync(wbDir, 0o755);
		}
	});
});

test('uninstall.js keeps pristine backup and state entry when unpatch fails with unwritable (POSIX)', (t) => {
	if (process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0)) {
		t.skip('chmod read-only test requires non-root POSIX');
		return;
	}
	withStateDir((stateDir) => {
		const { app, wbPath } = makeApp();
		patching.patch(app, SCRIPT_BODY);
		const wbDir = path.dirname(wbPath);
		const backup = patching.pristinePath(wbPath);
		assert.ok(fs.existsSync(backup));
		assert.ok(fs.existsSync(patching.stateFileFor()));

		fs.chmodSync(wbDir, 0o555);
		try {
			execFileSync(process.execPath, [path.join(__dirname, '..', 'uninstall.js')], {
				env: { ...process.env, SPRINGY_STATE_DIR: stateDir, SPRINGY_APP_ROOT: '' },
			});
			assert.ok(fs.existsSync(backup), 'pristine backup retained on unwritable failure');
			assert.strictEqual(patching.loadRecordedAppRoot(), path.resolve(app), 'state entry retained on unwritable failure');
		} finally {
			fs.chmodSync(wbDir, 0o755);
		}
	});
});
