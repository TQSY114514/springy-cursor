// Unit tests for pure runtime logic exported by runtime/springy-cursor.js.

const test = require('node:test');
const assert = require('node:assert');

const runtimePath = require.resolve('../runtime/springy-cursor.js');

function loadRuntime(config) {
	delete require.cache[runtimePath];
	const hadWindow = 'window' in global;
	const prevWindow = global.window;
	try {
		if (config !== undefined) {
			global.window = { SPRINGY_CONFIG: config };
		} else {
			delete global.window;
		}
		return require(runtimePath);
	} finally {
		if (hadWindow) global.window = prevWindow;
		else delete global.window;
	}
}

test('Spring converges to rest and resets instantaneously when animationLength is 0', () => {
	const { Spring } = loadRuntime();

	const s = new Spring(0.125);
	s.position = 100;
	let active = true;
	for (let i = 0; i < 120 && active; i++) {
		active = s.update(1 / 60);
	}
	assert.strictEqual(active, false, 'spring settled');
	assert.ok(Math.abs(s.position) < 0.01, `expected settled position < 0.01, got ${s.position}`);

	const instant = new Spring(0);
	instant.position = 80;
	instant.velocity = 200;
	assert.strictEqual(instant.update(1 / 60), false, 'instant spring resets on first step');
	assert.strictEqual(instant.position, 0);
	assert.strictEqual(instant.velocity, 0);
});

test('Corner alignment ranking distinguishes leading vs trailing corners', () => {
	const { Corner } = loadRuntime();
	const dim = { width: 8, height: 18 };
	const corners = [
		{ x: -0.5, y: -0.5 }, // TL
		{ x: 0.5, y: -0.5 }, // TR
		{ x: 0.5, y: 0.5 }, // BR
		{ x: -0.5, y: 0.5 }, // BL
	].map((rp) => {
		const c = new Corner(rp);
		c.snap({ x: 0, y: 0 }, dim);
		return c;
	});

	const alignments = corners.map((c) => c.calculateDirectionAlignment(dim, { x: 100, y: 0 }));
	assert.ok(alignments[1] > alignments[0], 'right corners lead when moving right');
	assert.ok(alignments[2] > alignments[3], 'bottom-right leads bottom-left when moving right');
});

test('Corner jump applies hardSnap and supports leadingSnapFactor: 0', () => {
	const { Corner } = loadRuntime({ preset: 'custom', animationLength: 0.125, leadingSnapFactor: 0, hardSnap: true, leadingSnapThreshold: 0.5 });
	const dim = { width: 8, height: 18 };
	const leadingCorner = new Corner({ x: 0.5, y: 0.5 });
	const trailingCorner = new Corner({ x: -0.5, y: -0.5 });
	leadingCorner.snap({ x: 0, y: 0 }, dim);
	trailingCorner.snap({ x: 0, y: 0 }, dim);

	leadingCorner.jump({ x: 200, y: 0 }, dim, 3, false);
	trailingCorner.jump({ x: 200, y: 0 }, dim, 0, false);

	assert.strictEqual(leadingCorner.ax.animationLength, 0, 'leading corner snaps instantaneously');
	assert.strictEqual(leadingCorner.ay.animationLength, 0);
	assert.strictEqual(trailingCorner.ax.animationLength, 0.125, 'trailing corner keeps full trail length');
});

test('buildRuntimeSettings honors presets, custom overrides, and hideNativeCursor', () => {
	const { PRESETS, buildRuntimeSettings } = loadRuntime();

	for (const name of ['neovide', 'subtle', 'zed']) {
		const s = buildRuntimeSettings({ preset: name, animationLength: 99, hardSnap: false });
		assert.strictEqual(s.preset, name);
		assert.strictEqual(s.animationLength, PRESETS[name].animationLength, `${name} ignores custom animationLength`);
		assert.strictEqual(s.hardSnap, PRESETS[name].hardSnap, `${name} ignores custom hardSnap`);
		assert.strictEqual(s.hideNativeCursor, true, 'hideNativeCursor defaults to true');
	}

	const custom = buildRuntimeSettings({
		preset: 'custom',
		animationLength: 0.25,
		shortAnimationLength: 0.08,
		rankTrailFactors: [1, 0.8, 0.4, 0.2],
		hardSnap: false,
		leadingSnapFactor: 0,
		leadingSnapThreshold: 0.7,
		hideNativeCursor: false,
	});
	assert.strictEqual(custom.animationLength, 0.25);
	assert.strictEqual(custom.shortAnimationLength, 0.08);
	assert.deepStrictEqual(custom.rankTrailFactors, [1, 0.8, 0.4, 0.2]);
	assert.strictEqual(custom.hardSnap, false);
	assert.strictEqual(custom.leadingSnapFactor, 0);
	assert.strictEqual(custom.leadingSnapThreshold, 0.7);
	assert.strictEqual(custom.hideNativeCursor, false);
});

test('normalizeColorCss accepts all standard CSS color forms and falls back safely', () => {
	const { normalizeColorCss, resolveColor } = loadRuntime();

	assert.strictEqual(normalizeColorCss('#f0a'), '#f0a');
	assert.strictEqual(normalizeColorCss('#0f08'), '#0f08');
	assert.strictEqual(normalizeColorCss('0f08'), '#0f08');
	assert.strictEqual(normalizeColorCss('#00e5ff'), '#00e5ff');
	assert.strictEqual(normalizeColorCss('#00e5ff80'), '#00e5ff80');
	assert.strictEqual(normalizeColorCss('00ff00'), '#00ff00');
	assert.strictEqual(normalizeColorCss('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
	assert.strictEqual(normalizeColorCss('rgba(10, 20, 30, 0.5)'), 'rgba(10, 20, 30, 0.5)');
	assert.strictEqual(normalizeColorCss('hsl(200 100% 50%)'), 'hsl(200 100% 50%)');
	assert.strictEqual(normalizeColorCss('oklch(0.7 0.15 240)'), 'oklch(0.7 0.15 240)');
	assert.strictEqual(normalizeColorCss('white'), 'white');
	assert.strictEqual(normalizeColorCss(''), '#FFC0CB');
	assert.strictEqual(normalizeColorCss('#xyz'), '#FFC0CB');
	assert.strictEqual(normalizeColorCss('#12345'), '#FFC0CB');
	assert.strictEqual(normalizeColorCss('12345'), '#FFC0CB');
	assert.strictEqual(normalizeColorCss('#1234567'), '#FFC0CB');
	assert.strictEqual(normalizeColorCss('rgb(1,2,3); background:red'), '#FFC0CB');

	assert.deepStrictEqual(resolveColor('#0f08'), { r: 0, g: 255, b: 0, a: 136 });
	assert.deepStrictEqual(resolveColor('#12345'), { r: 255, g: 192, b: 203, a: 255 });
});
