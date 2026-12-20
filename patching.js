// Pure Node helpers for patching workbench.html.
//
// No `vscode` import on purpose: the `vscode:uninstall` hook runs this file
// outside the extension host, where the vscode module does not exist.
// The extension passes `vscode.env.appRoot` in; the uninstall hook derives it
// from `process.execPath`.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SENTINEL = 'SPRINGY-CURSOR-RUNTIME';
const START = '<!-- !! SPRINGY-CURSOR-START !! -->';
const END = '<!-- !! SPRINGY-CURSOR-END !! -->';
const SCRIPT_FILENAME = 'springy-cursor.js';
const PRISTINE_SUFFIX = '.springy-pristine';
const DEFAULT_STATE_FILE = path.join(os.homedir(), '.springy-cursor-state.json');

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scriptPathFor(file) {
	return path.join(path.dirname(file), SCRIPT_FILENAME);
}

function stateFilePath() {
	return process.env.SPRINGY_STATE_FILE || DEFAULT_STATE_FILE;
}

function loadRecordedAppRoots() {
	try {
		const raw = fs.readFileSync(stateFilePath(), 'utf8');
		const parsed = JSON.parse(raw);
		if (parsed && Array.isArray(parsed.appRoots)) {
			return parsed.appRoots.filter((entry) => typeof entry === 'string' && entry.length > 0);
		}
	} catch {
		// missing or unreadable state file
	}
	return [];
}

function saveRecordedAppRoots(roots) {
	const file = stateFilePath();
	try {
		if (!roots.length) {
			if (fs.existsSync(file)) fs.unlinkSync(file);
			return;
		}
		fs.writeFileSync(file, JSON.stringify({ appRoots: roots }, null, '\t'));
	} catch {
		// read-only home directory should never break patching/unpatching
	}
}

function recordAppRoot(appRoot) {
	if (!appRoot) return;
	const resolved = path.resolve(appRoot);
	const roots = loadRecordedAppRoots();
	if (roots.includes(resolved)) return;
	roots.push(resolved);
	saveRecordedAppRoots(roots);
}

function forgetAppRoot(appRoot) {
	if (!appRoot) return;
	const resolved = path.resolve(appRoot);
	const roots = loadRecordedAppRoots();
	const next = roots.filter((entry) => entry !== resolved);
	if (next.length !== roots.length) {
		saveRecordedAppRoots(next);
	}
}

function workbenchCandidates(appRoot) {
	if (!appRoot) return [];
	const codeDir = path.join(appRoot, 'out', 'vs', 'code');
	const found = [];
	for (const dirName of ['electron-browser', 'electron-sandbox']) {
		for (const fileName of ['workbench.html', 'workbench.esm.html', 'workbench-dev.html']) {
			const candidate = path.join(codeDir, dirName, 'workbench', fileName);
			if (fs.existsSync(candidate)) found.push(candidate);
		}
	}
	return found;
}

function hashOf(file) {
	return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('base64').replace(/=+$/, '');
}

// Remove our marker block plus any inline script carrying our sentinel (that is
// what a legacy Custom CSS and JS Loader injection of this runtime looks like).
// Everything else in the file, including other people's custom CSS, stays.
function stripOwn(html) {
	let out = html.replace(new RegExp(`${escapeRegExp(START)}[\\s\\S]*?${escapeRegExp(END)}\\n?`, 'g'), '');
	out = out.replace(/<script>([\s\S]*?)<\/script>/g, (match, body) => (body.includes(SENTINEL) ? '' : match));
	return out;
}

function pristinePath(file) {
	return file + PRISTINE_SUFFIX;
}

// Keep one untouched copy of the original so a full restore is possible.
function ensurePristine(file, html) {
	const backup = pristinePath(file);
	if (fs.existsSync(backup)) return;
	const dir = path.dirname(file);
	let source = null;
	try {
		source = fs.readdirSync(dir).find((name) => name.endsWith('.bak-custom-css'));
	} catch {
		source = null;
	}
	if (source) {
		const candidate = path.join(dir, source);
		try {
			const candidateHtml = fs.readFileSync(candidate, 'utf8');
			if (!candidateHtml.includes(SENTINEL) && !candidateHtml.includes(START)) {
				fs.copyFileSync(candidate, backup);
				return;
			}
		} catch {
			// fall through to the plain copy below
		}
	}
	if (!html.includes(SENTINEL) && !html.includes(START) && !html.includes('VSCODE-CUSTOM-CSS-START')) {
		fs.copyFileSync(file, backup);
	}
}

// VS Code verifies sha256 (base64, unpadded) of its own files at startup; a
// patched workbench.html always mismatches, which raises the "installation
// appears to be corrupt" notice. Rewrite only the matching checksum values via
// regex so the rest of product.json keeps its exact original formatting.
function syncChecksum(appRoot) {
	if (!appRoot) return 'unavailable';
	const productPath = path.join(appRoot, 'product.json');
	const candidates = workbenchCandidates(appRoot);
	if (!candidates.length || !fs.existsSync(productPath)) return 'unavailable';

	let prodText;
	try {
		prodText = fs.readFileSync(productPath, 'utf8');
	} catch {
		return 'unavailable';
	}
	if (!prodText.includes('"checksums"')) return 'unavailable';

	const outDir = path.join(appRoot, 'out');
	let nextText = prodText;
	let changed = false;
	for (const file of candidates) {
		const rel = path.relative(outDir, file).split(path.sep).join('/');
		const re = new RegExp(`("${escapeRegExp(rel)}"\\s*:\\s*")([^"]*)(")`);
		const m = nextText.match(re);
		if (!m) continue;
		const actual = hashOf(file);
		if (m[2] !== actual) {
			nextText = nextText.replace(re, () => `${m[1]}${actual}${m[3]}`);
			changed = true;
		}
	}
	if (!changed) return 'ok';

	try {
		fs.writeFileSync(productPath, nextText);
	} catch {
		return 'unwritable';
	}
	return 'synced';
}

function isPatched(appRoot) {
	return workbenchCandidates(appRoot).some((file) => {
		try {
			const html = fs.readFileSync(file, 'utf8');
			if (html.includes(START) && html.includes(SCRIPT_FILENAME)) {
				return fs.existsSync(scriptPathFor(file));
			}
			return html.includes(SENTINEL);
		} catch {
			return false;
		}
	});
}

// Returns 'patched' | 'unchanged' | 'unavailable' | 'unwritable'.
function patch(appRoot, scriptText) {
	const candidates = workbenchCandidates(appRoot);
	if (!candidates.length) return 'unavailable';

	// isPatched() and stripOwn() key off the sentinel, so never rely on the
	// caller remembering to add it: baking it in here keeps the two in sync.
	const body = String(scriptText).includes(SENTINEL) ? String(scriptText) : `// ${SENTINEL}\n${scriptText}`;

	let result = 'unchanged';
	let anyPatched = false;
	for (const file of candidates) {
		let html;
		try {
			html = fs.readFileSync(file, 'utf8');
		} catch {
			continue;
		}
		ensurePristine(file, html);

		// Migrate legacy inline patches (which stripped CSP) back to the pristine
		// HTML when safe so the native Content-Security-Policy is restored.
		const backup = pristinePath(file);
		let base;
		if (
			fs.existsSync(backup) &&
			(html.includes(START) || html.includes(SENTINEL)) &&
			!html.includes('VSCODE-CUSTOM-CSS-START')
		) {
			try {
				base = fs.readFileSync(backup, 'utf8');
			} catch {
				base = stripOwn(html);
			}
		} else {
			base = stripOwn(html);
		}

		const scriptFile = scriptPathFor(file);
		let existingScript = null;
		try {
			existingScript = fs.readFileSync(scriptFile, 'utf8');
		} catch {
			existingScript = null;
		}
		if (existingScript !== body) {
			try {
				fs.writeFileSync(scriptFile, body);
				result = 'patched';
			} catch {
				return 'unwritable';
			}
		}

		// External same-origin scripts are allowed by `script-src 'self'`, so we
		// keep VS Code's Content-Security-Policy meta tag completely intact.
		const block = `${START}\n<script src="./${SCRIPT_FILENAME}"></script>\n${END}\n`;
		const anchor = base.includes('</body>') ? base.lastIndexOf('</body>') : base.lastIndexOf('</head>');
		if (anchor < 0) continue;
		const next = base.slice(0, anchor) + block + base.slice(anchor);

		if (next !== html) {
			try {
				fs.writeFileSync(file, next);
				result = 'patched';
			} catch {
				return 'unwritable';
			}
		}
		anyPatched = true;
	}
	syncChecksum(appRoot);
	if (anyPatched) recordAppRoot(appRoot);
	return result;
}

// Returns 'removed' | 'unchanged' | 'unavailable' | 'unwritable'.
function unpatch(appRoot) {
	const candidates = workbenchCandidates(appRoot);
	if (!candidates.length) return 'unavailable';

	let result = 'unchanged';
	for (const file of candidates) {
		const scriptFile = scriptPathFor(file);
		if (fs.existsSync(scriptFile)) {
			try {
				fs.unlinkSync(scriptFile);
				result = 'removed';
			} catch {
				return 'unwritable';
			}
		}

		let html;
		try {
			html = fs.readFileSync(file, 'utf8');
		} catch {
			continue;
		}
		const stripped = stripOwn(html);
		// Nothing of ours (or of the loader) is left: restore the pristine copy so
		// any legacy CSP removal is reverted byte for byte.
		let next = stripped;
		const backup = pristinePath(file);
		if (!stripped.includes('VSCODE-CUSTOM-CSS-START') && fs.existsSync(backup)) {
			try {
				next = fs.readFileSync(backup, 'utf8');
			} catch {
				next = stripped;
			}
		}
		if (next === html) continue;

		try {
			fs.writeFileSync(file, next);
			result = 'removed';
		} catch {
			return 'unwritable';
		}
	}
	syncChecksum(appRoot);
	forgetAppRoot(appRoot);
	return result;
}

function removePristine(appRoot) {
	for (const file of workbenchCandidates(appRoot)) {
		try {
			fs.unlinkSync(pristinePath(file));
		} catch {
			// nothing to clean up
		}
	}
}

function checkAppDir(baseDir) {
	for (const resourcesName of ['resources', 'Resources']) {
		const candidate = path.join(baseDir, resourcesName, 'app');
		if (fs.existsSync(path.join(candidate, 'product.json'))) return candidate;
	}
	return null;
}

// Resolve `<install>/<hash>/resources/app` or macOS `<App>.app/Contents/Resources/app`
// from an executable path (what the uninstall hook gets in `process.execPath`).
function appRootFromExecPath(execPath) {
	if (!execPath) return null;
	const installRoot = path.dirname(execPath);

	const direct = checkAppDir(installRoot);
	if (direct) return direct;

	let entries;
	try {
		entries = fs.readdirSync(installRoot, { withFileTypes: true });
	} catch {
		entries = [];
	}
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const found = checkAppDir(path.join(installRoot, entry.name));
		if (found) return found;
	}

	// Walk up to 5 ancestor directories for macOS `.app/Contents/MacOS/Electron`,
	// `Frameworks/... Helper`, and Linux `bin/code` layouts.
	let current = installRoot;
	for (let depth = 0; depth < 5; depth++) {
		const parent = path.dirname(current);
		if (!parent || parent === current) break;
		const found = checkAppDir(parent);
		if (found) return found;
		current = parent;
	}
	return null;
}

module.exports = {
	SENTINEL,
	START,
	END,
	SCRIPT_FILENAME,
	PRISTINE_SUFFIX,
	workbenchCandidates,
	scriptPathFor,
	stateFilePath,
	loadRecordedAppRoots,
	recordAppRoot,
	forgetAppRoot,
	hashOf,
	stripOwn,
	pristinePath,
	ensurePristine,
	syncChecksum,
	isPatched,
	patch,
	unpatch,
	removePristine,
	appRootFromExecPath,
};
