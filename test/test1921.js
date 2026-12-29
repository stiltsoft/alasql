if (typeof exports === 'object') {
	var assert = require('assert');
	var alasql = require('..');
}

describe('Test 1921 - SQL text can not break out into the generated JS', function () {
	var root = typeof globalThis !== 'undefined' ? globalThis : window;
	var CODE = '(globalThis.PWN1921=1)';
	var saved;

	beforeEach(function () {
		saved = {
			disablejsfunc: alasql.options.disablejsfunc,
			cache: alasql.options.cache,
		};
		alasql('CREATE DATABASE IF NOT EXISTS test1921; USE test1921');
		alasql.options.disablejsfunc = true;
		alasql.options.cache = false;
		delete root.PWN1921;
	});

	afterEach(function () {
		alasql.options.disablejsfunc = saved.disablejsfunc;
		alasql.options.cache = saved.cache;
		delete root.PWN1921;
		alasql('DROP DATABASE test1921');
	});

	// A query may throw or return anything, but must not run the injected code
	function assertNotExecuted(sql) {
		try {
			alasql(sql, [[{a: 1}]]);
		} catch (e) {}
		assert.strictEqual(root.PWN1921, undefined, sql);
	}

	describe('operator !', function () {
		it('escapes the operand', function () {
			assertNotExecuted('SELECT "toString"![x"+' + CODE + '+"] AS p FROM ?');
			assertNotExecuted('SELECT "toString"!`x"+' + CODE + '+"` AS p FROM ?');
			assertNotExecuted('SELECT * FROM ? WHERE "toString"![x"+' + CODE + '+"]');
		});

		it('does not expose Function', function () {
			var res = alasql('SELECT "constructor"!constructor AS p FROM ?', [[{a: 1}]]);
			assert.strictEqual(res[0].p, null);
			assertNotExecuted(
				'SELECT {r:({f:("constructor"!constructor)}->f("globalThis.PWN1921=1"))}->r() AS p FROM ?'
			);
		});

		it('still reads properties of graph objects', function () {
			alasql('CREATE VERTEX #olga SET name="Olga", age=56');
			var data = [[{id: 'olga'}]];
			assert.deepStrictEqual(alasql('SELECT id!name AS n, id![age] AS g FROM ?', data), [
				{n: 'Olga', g: 56},
			]);
			assert.deepStrictEqual(alasql('SELECT id!nope AS n FROM ?', data), [{n: undefined}]);
			assert.deepStrictEqual(
				alasql('SELECT id!name AS n FROM ? WHERE id!age > 50 ORDER BY id!name', data),
				[{n: 'Olga'}]
			);
			assert.deepStrictEqual(
				alasql('SELECT id!name AS n, COUNT(*) AS c FROM ? GROUP BY id!name', data),
				[{n: 'Olga', c: 1}]
			);
		});
	});

	describe('identifiers', function () {
		it('escapes a backslash in table and column names', function () {
			assertNotExecuted('SELECT * FROM ? WHERE [\\].`+' + CODE + ']//`');
		});

		it('does not take code from a tab in a GROUP BY column', function () {
			assertNotExecuted('SELECT COUNT(*) AS c FROM ? GROUP BY [a\t' + CODE + ']');
		});

		it('supports a backslash and a tab in column names', function () {
			['a\\b', 'a\\', 'a\tb'].forEach(function (name) {
				var rows = [{}, {}];
				rows[0][name] = 2;
				rows[1][name] = 1;
				var col = '[' + name + ']';
				assert.deepStrictEqual(
					alasql('SELECT ' + col + ' AS v FROM ? WHERE ' + col + ' > 0 ORDER BY ' + col, [rows]),
					[{v: 1}, {v: 2}]
				);
				assert.deepStrictEqual(alasql('SELECT SUM(' + col + ') AS v FROM ?', [rows]), [{v: 3}]);
				alasql('CREATE TABLE t (' + col + ' INT)');
				alasql('INSERT INTO t (' + col + ') VALUES (5)');
				alasql('UPDATE t SET ' + col + ' = ' + col + ' + 1');
				assert.deepStrictEqual(alasql('SELECT VALUE ' + col + ' FROM t'), 6);
				alasql('DROP TABLE t');
			});
		});

		['5"', 'a\\b', 'a\\', 'a\nb', 'a\tb'].forEach(function (name) {
			it('keeps a GROUP BY column named ' + JSON.stringify(name), function () {
				var col = '[' + name + ']';
				var row = function (value, rest) {
					var res = {};
					res[name] = value;
					return Object.assign(res, rest);
				};
				var data = [[row(3, {b: 1, z: 1}), row(1, {b: 2, z: 2}), row(1, {b: 2, z: 5})]];
				var select = 'SELECT ' + col + ', SUM(z) AS s FROM ? GROUP BY ';

				assert.deepStrictEqual(alasql(select + col, data), [row(3, {s: 1}), row(1, {s: 7})]);
				assert.deepStrictEqual(alasql(select + col + ' ORDER BY ' + col, data), [
					row(1, {s: 7}),
					row(3, {s: 1}),
				]);
				assert.deepStrictEqual(alasql(select + col + ' HAVING SUM(z) > 1', data), [row(1, {s: 7})]);
				assert.deepStrictEqual(alasql(select + 'ROLLUP(' + col + ')', data), [
					row(null, {s: 8}),
					row(3, {s: 1}),
					row(1, {s: 7}),
				]);
				assert.deepStrictEqual(
					alasql('SELECT ' + col + ' AS k, b, SUM(z) AS s FROM ? GROUP BY ' + col + ', b', data),
					[
						{k: 3, b: 1, s: 1},
						{k: 1, b: 2, s: 7},
					]
				);
			});
		});
	});

	describe('names from the prototype chain', function () {
		var viaFunction = function (js) {
			return '{r:({f:' + js + '}->f("globalThis.PWN1921=1"))}->r()';
		};
		// Object gives Function through the property descriptor
		var viaObject = function (js) {
			return (
				'{r:(' +
				js +
				'->getOwnPropertyDescriptor(' +
				js +
				'->getPrototypeOf(' +
				js +
				'),"constructor")->[value]("globalThis.PWN1921=1"))}->r()'
			);
		};

		beforeEach(function () {
			alasql('CREATE TABLE T1 (a INT); INSERT INTO T1 VALUES (1)');
		});

		[
			viaFunction('[constructor].[constructor]'),
			viaObject('T1.[constructor]'),
			viaObject('[constructor]'),
			viaObject('#[constructor]'),
			viaObject('@constructor'),
			viaObject('$constructor'),
		].forEach(function (expr) {
			it('does not run ' + expr.substr(0, 45), function () {
				assertNotExecuted('SELECT ' + expr + ' AS p FROM T1');
				assertNotExecuted('SELECT * FROM T1 WHERE ' + expr);
				assertNotExecuted('UPDATE T1 SET a = ' + expr);
				assertNotExecuted('DELETE FROM T1 WHERE ' + expr);
				assertNotExecuted('IF ' + expr + ' SELECT 1');
				assertNotExecuted('SEARCH / WHERE(' + expr + ') FROM T1');
			});
		});

		it('does not read inherited properties', function () {
			assert.deepStrictEqual(
				alasql('SELECT #[constructor] AS a, @constructor AS b, $constructor AS c FROM T1'),
				[{a: undefined, b: undefined, c: undefined}]
			);
			alasql('CREATE TABLE T2 ([constructor] INT); INSERT INTO T2 VALUES {a:1}');
			assert.deepStrictEqual(alasql('SELECT * FROM T2'), [{constructor: undefined}]);
			assert.deepStrictEqual(alasql('SELECT T2.[constructor] AS v FROM T2'), [{v: undefined}]);
		});

		it('does not read constructor of Object.prototype used as a row', function () {
			var res = alasql('SELECT z.[constructor] AS v FROM ? z', [[Object.prototype]]);
			assert.deepStrictEqual(res, [{v: undefined}]);
		});

		it('does not call methods of functions', function () {
			assert.throws(function () {
				alasql('SELECT a->keys(1) AS v FROM ?', [[{a: Object}]]);
			}, /forbidden/);
			assert.throws(function () {
				alasql('SELECT a->f("1") AS v FROM ?', [[{a: {f: Function}}]]);
			}, /forbidden/);
		});

		it('calculated keys do not bypass the deny list of ->', function () {
			alasql.vars.x = {a: 1, 0: 2};
			alasql.vars.k = ['__proto__'];
			['@k', '@["__proto__"]', '@["constructor"]'].forEach(function (key) {
				assert.strictEqual(alasql(`SELECT VALUE @x->(${key})`), null, key);
			});
			assert.strictEqual(alasql('SELECT VALUE @x->(@["a"])'), 1);
			assert.strictEqual(alasql('SELECT VALUE @x->(1-1)'), 2);
			delete alasql.vars.x;
			delete alasql.vars.k;
		});

		it('does not call accessor methods', function () {
			['__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__'].forEach(
				function (name) {
					assert.throws(
						() => alasql(`SELECT {}->${name}("__proto__") AS p FROM ?`, [[{a: 1}]]),
						/Access to dangerous property/
					);
				}
			);
		});

		it('still calls methods of data', function () {
			assert.deepStrictEqual(alasql('SELECT a->substr(1,2) AS v FROM ?', [[{a: 'abcd'}]]), [
				{v: 'bc'},
			]);
			assert.throws(function () {
				alasql('SELECT a->nope() AS v FROM ?', [[{a: 'abcd'}]]);
			}, /nope is not a function/);
		});

		it('supports columns named like prototype members', function () {
			['constructor', 'toString', 'prototype'].forEach(function (name) {
				var col = '[' + name + ']';
				alasql('CREATE TABLE T3 (' + col + ' INT, b INT)');
				alasql('INSERT INTO T3 (' + col + ', b) VALUES (3,1),(1,2),(1,5)');
				assert.deepStrictEqual(alasql('SELECT ' + col + ' AS v FROM T3 WHERE ' + col + ' > 1'), [
					{v: 3},
				]);
				assert.deepStrictEqual(
					alasql('SELECT ' + col + ' AS v, SUM(b) AS s FROM T3 GROUP BY ' + col),
					[
						{v: 3, s: 1},
						{v: 1, s: 7},
					]
				);
				assert.strictEqual(alasql('SELECT * FROM T3')[0][name], 3);
				alasql('DROP TABLE T3');
			});
		});
	});

	describe('SET and prototype pollution', function () {
		const PAYLOAD = "'(globalThis.PWN1921=1)'";
		const builtins = [Object.prototype, Array.prototype, Function.prototype, Object];
		let before;

		beforeEach(function () {
			before = builtins.map(obj => Object.getOwnPropertyNames(obj));
			alasql.vars.x = {};
			alasql.vars.k = ['__proto__'];
		});

		afterEach(function () {
			// Clean up even when the test fails, otherwise all other tests are affected
			builtins.forEach(function (obj, i) {
				Object.getOwnPropertyNames(obj).forEach(function (name) {
					if (!before[i].includes(name)) delete obj[name];
				});
			});
			['x', 'k', 'n', 'p', 'g'].forEach(name => delete alasql.vars[name]);
		});

		function assertNotPolluted(sqls) {
			sqls.forEach(function (sql) {
				try {
					alasql(sql, [{}]);
				} catch (err) {
					// An error is fine, a changed prototype is not
				}
			});
			builtins.forEach(function (obj, i) {
				assert.deepStrictEqual(Object.getOwnPropertyNames(obj), before[i], sqls.join('; '));
			});
			assertNotExecuted('SELECT CONVERT(INT, a) AS a FROM ?');
			assertNotExecuted('SELECT CAST(a AS INT) AS a FROM ?');
		}

		it('SET does not write to prototypes', function () {
			[
				'@x->constructor->prototype->style',
				'@x->__proto__->style',
				'@x->("__proto__")->dbsize',
				'@x->(@["__proto__"])->dbprecision',
				'@x->(@k)->style',
				'@__proto__->style',
				'@constructor->prototype->style',
				'$__proto__->style',
				'@x->__proto__',
				'@x->[__proto__]->[style]',
				'@x->constructor->keys',
				'@__proto__',
			].forEach(function (path) {
				const sql = `SET ${path} = ${PAYLOAD}`;
				assert.throws(() => alasql(sql, [{}]), /Access to dangerous property/, sql);
				assertNotPolluted([sql]);
			});
		});

		it('SET still writes to data', function () {
			alasql.vars.x = {list: [1, 2], constructor: {a: 1}};
			alasql.vars.k = 'b';
			alasql('SET @x->a = 1');
			alasql('SET @x->(@k) = 2');
			alasql('SET @x->list->1 = 3');
			alasql('SET @x->list->(1+1) = 4');
			alasql('SET @x->constructor->a = 5');
			alasql('SET @x->[call] = 6');
			assert.deepStrictEqual(alasql.vars.x, {
				list: [1, 3, 4],
				constructor: {a: 5},
				a: 1,
				b: 2,
				call: 6,
			});
		});
	});

	describe('IN with cache', function () {
		it('escapes the list', function () {
			alasql.options.cache = true;
			assertNotExecuted('SELECT * FROM ? WHERE a IN (\'x"]||' + CODE + '||alasql.sets["\')');
			assertNotExecuted('SELECT * FROM ? WHERE a NOT IN (\'x"]||' + CODE + '||alasql.sets["\')');
		});

		it('matches values with quotes and backslashes', function () {
			alasql.options.cache = true;
			var data = [[{a: 'x"y'}, {a: 'x\\y'}, {a: 'z'}]];
			assert.deepStrictEqual(alasql("SELECT * FROM ? WHERE a IN ('x\"y', 'x\\y')", data), [
				{a: 'x"y'},
				{a: 'x\\y'},
			]);
			assert.deepStrictEqual(alasql("SELECT * FROM ? WHERE a NOT IN ('x\"y', 'x\\y')", data), [
				{a: 'z'},
			]);
		});
	});

	describe('JSON literals', function () {
		it('escapes quotes in keys and values', function () {
			assertNotExecuted('SELECT {a:\'x"+' + CODE + '+"\'} AS p FROM ?');
			assertNotExecuted('SELECT {[x":' + CODE + ',"y]:1} AS p FROM ?');
		});

		it('keeps escape sequences', function () {
			assert.deepStrictEqual(alasql('SELECT {a:"x\\ty", b:"q\\"q"} AS p FROM ?', [[{a: 1}]]), [
				{p: {a: 'x\ty', b: 'q"q'}},
			]);
		});
	});

	describe('option disablejsfunc', function () {
		it('can not be disabled from SQL', function () {
			['SET disablejsfunc OFF', 'SET [DisableJsFunc] = OFF'].forEach(function (sql) {
				assert.throws(function () {
					alasql(sql);
				}, /disablejsfunc/);
				assert.strictEqual(alasql.options.disablejsfunc, true);
			});
			assertNotExecuted('SELECT ``globalThis.PWN1921=1`` AS p FROM ?');
		});

		it('can be enabled from SQL, other options are not affected', function () {
			alasql.options.disablejsfunc = false;
			alasql('SET disablejsfunc ON');
			assert.strictEqual(alasql.options.disablejsfunc, true);
			alasql('SET cache ON');
			assert.strictEqual(alasql.options.cache, true);
		});

		it('forbids REQUIRE', function () {
			[
				'REQUIRE "test203myfn.js1"',
				'REQUIRE "http://localhost/x.js"',
				'REQUIRE ECHO',
				'IF 1=1 REQUIRE "test203myfn.js1"',
				'SELECT 1; REQUIRE "test203myfn.js1"',
			].forEach(function (sql) {
				assert.throws(
					function () {
						alasql(sql);
					},
					/REQUIRE is forbidden/,
					sql
				);
			});
		});

		it('rejects a promise with REQUIRE', function () {
			return alasql.promise('REQUIRE "test203myfn.js1"').then(
				function () {
					assert.fail('must be rejected');
				},
				function (err) {
					assert.ok(/REQUIRE is forbidden/.test(err.message));
				}
			);
		});

		if (typeof exports === 'object') {
			it('allows REQUIRE when the option is off', function () {
				delete alasql.fn.myfn;
				alasql.options.disablejsfunc = false;
				assert.strictEqual(alasql('REQUIRE "' + __dirname + '/test203myfn.js1"'), 1);
				assert.strictEqual(alasql('SELECT VALUE myfn(3)'), 9);
			});
		}
	});
});
