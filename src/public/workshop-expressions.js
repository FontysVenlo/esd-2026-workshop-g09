// Small, bounded expression language shared by the two workshop consoles.
// Every identifier (including dotted names) is looked up as one exact key.
// The parser never evaluates JavaScript or follows user-provided property paths.
(function (root) {
    'use strict';
    const precedence = new Map([
        ['||',1], ['&&',2],
        ['==',3], ['!=',3], ['<',3], ['>',3], ['<=',3], ['>=',3],
        ['+',4], ['-',4], ['*',5], ['/',5], ['%',5], ['**',6]
    ]);
    function number(value) {
        if (!Number.isFinite(value)) throw Error('Expected a finite number. Check your fields and divisor.');
        return value;
    }
    function scalar(value) {
        if (typeof value === 'string' || typeof value === 'boolean') return value;
        return number(value);
    }
    function binary(a, op, b) {
        if (op === '==' || op === '!=') {
            const same = a===null || b===null ? a===b : scalar(a)===scalar(b);
            return op==='==' ? same : !same;
        }
        if (op === '+' && (typeof a === 'string' || typeof b === 'string'))
            return (String(scalar(a)) + String(scalar(b))).slice(0, 100);
        number(a); number(b);
        switch (op) {
            case '+': return number(a + b);
            case '-': return number(a - b);
            case '*': return number(a * b);
            case '/': return number(a / b);
            case '%': return number(a % b);
            case '**': return number(a ** b);
            case '<': return a < b;
            case '>': return a > b;
            case '<=': return a <= b;
            case '>=': return a >= b;
        }
    }
    function compile(source, functions = {}) {
        if (!source.trim()) throw Error('Enter a field or an expression.');
        if (source.length > 160) throw Error('Keep each expression under 161 characters.');
        if (source.includes('`')) throw Error('Template strings (`…`) aren’t supported here. Join text with +, for example "#" + player.code.');
        if (/(^|[^\w\]])\s*\[/.test(source)) throw Error('Arrays and [ ] aren’t supported here. Use the fields from the API list.');
        const lexer = /\s*(0[xX][\da-fA-F]+|\d+(?:\.\d+)?|"[^"\r\n]*"|'[^'\r\n]*'|[a-zA-Z_]\w*(?:\[\d{1,3}\])?(?:\??\.\w+)*|===?|!==?|&&|\|\||\*\*|<=|>=|[-+*/%(),?:<>!])/y;
        const tokens = [];
        source = source.trim();
        while (lexer.lastIndex < source.length) {
            const match = lexer.exec(source);
            if (!match) throw Error('Use one expression. Check quotes, operators and field names.');
            const token=match[1];
            if (tokens.push(token==='==='?'==':token==='!=='?'!=':token) > 64) throw Error('Too many terms. Try a shorter expression.');
        }
        let i = 0;
        function take(s) { if (tokens[i] === s) { i++; return true; } return false; }
        function expect(s) { if (!take(s)) throw Error('Expected ' + s); }
        function atom() {
            if (take('!')) { const f = atom(); return env => !f(env); }
            if (take('-')) { const f = atom(); return env => -number(f(env)); }
            if (take('(')) { const f = expression(); expect(')'); return f; }
            const word = tokens[i++];
            if (!word) throw Error('The expression needs another value.');
            if (word==='null') return ()=>null;
            if (word==='true' || word==='false') return ()=>word==='true';
            if (/^\d/.test(word)) { const n = number(Number(word)); return () => n; }
            if (/^["']/.test(word)) return () => word.slice(1,-1);
            if (!/^[a-zA-Z_]/.test(word)) throw Error('Unexpected ' + word);
            if (take('(')) {
                if (!Object.hasOwn(functions, word)) throw Error('Unknown function ' + word);
                const fn = functions[word], args = [];
                if (!take(')')) {
                    do { args.push(expression()); } while (take(','));
                    expect(')');
                }
                if (args.length !== fn.length) throw Error(word + ' takes ' + fn.length + ' argument(s).');
                return env => fn(...args.map(arg => number(arg(env))));
            }
            return env => {
                if (!Object.hasOwn(env, word) || env[word] === undefined)
                    throw Error('Unknown field ' + word + '. Check the API list and spelling.');
                return env[word];
            };
        }
        function expression(min = 0) {
            let left = atom();
            while (precedence.get(tokens[i]) >= min) {
                const op = tokens[i++], a = left, b = expression(precedence.get(op) + 1);
                left = op==='&&' ? env => a(env) && b(env)
                     : op==='||' ? env => a(env) || b(env)
                     : env => binary(a(env), op, b(env));
            }
            if (min === 0 && take('?')) {
                const test = left, yes = expression();
                expect(':');
                const no = expression();
                return env => scalar(test(env)) ? yes(env) : no(env);
            }
            return left;
        }
        const result = expression();
        if (i !== tokens.length) throw Error('Unexpected ' + tokens[i]);
        return result;
    }
    root.WorkshopExpressions = { compile, number, scalar };
})(window);
