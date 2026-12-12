// SPDX-License-Identifier: GPL-2.0-or-later
// A small, safe maths evaluator for Spotlight: no eval(), just a recursive-descent
// parser over numbers, + - * / ^ % !, brackets, a few functions and constants.
//
//   evaluate('2+2')          -> 4
//   evaluate('sqrt(2)*10')   -> 14.142135623730951
//   evaluate('20% * 150')    -> 30
//   evaluate('firefox')      -> null (not maths)

const FUNCTIONS = {
    sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, exp: Math.exp,
    ln: Math.log, log: Math.log10, log2: Math.log2,
    sin: x => Math.sin(x), cos: x => Math.cos(x), tan: x => Math.tan(x),
    asin: Math.asin, acos: Math.acos, atan: Math.atan,
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    round: Math.round, floor: Math.floor, ceil: Math.ceil,
};
const CONSTANTS = {pi: Math.PI, 'π': Math.PI, e: Math.E, tau: 2 * Math.PI};

function tokenize(text) {
    const tokens = [];
    const re = /\s*(?:(\d+(?:[.,]\d+)*(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?|([a-zπ]+\d?)|(\*\*|[-+*/×÷^%!()−]))/iy;
    let pos = 0;
    while (pos < text.length) {
        re.lastIndex = pos;
        const m = re.exec(text);
        if (!m) {
            if (/^\s*$/.test(text.slice(pos)))
                break;
            return null;
        }
        pos = re.lastIndex;
        if (m[1] !== undefined) {
            // 1,000,000 groups thousands; a lone comma is a decimal point (1,5)
            let n = m[1];
            n = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(n) ? n.replace(/,/g, '') : n.replace(',', '.');
            if ((n.match(/\./g) ?? []).length > 1)
                return null;
            tokens.push({type: 'num', value: Number(n) * (m[2] ? 10 ** Number(m[2]) : 1)});
        } else if (m[3] !== undefined) {
            tokens.push({type: 'name', value: m[3].toLowerCase()});
        } else {
            const op = {'**': '^', '×': '*', '÷': '/', '−': '-'}[m[4]] ?? m[4];
            tokens.push({type: 'op', value: op});
        }
    }
    return tokens;
}

function factorial(n) {
    if (n < 0 || !Number.isInteger(n) || n > 170)
        return NaN;
    let r = 1;
    for (let i = 2; i <= n; i++)
        r *= i;
    return r;
}

class Parser {
    constructor(tokens) {
        this.t = tokens;
        this.i = 0;
    }

    peek() {
        return this.t[this.i];
    }

    isOp(value) {
        const tok = this.peek();
        return tok?.type === 'op' && tok.value === value;
    }

    expect(value) {
        if (!this.isOp(value))
            throw new Error(`expected ${value}`);
        this.i++;
    }

    // expr := term (('+'|'-') term)*
    expr() {
        let v = this.term();
        while (this.isOp('+') || this.isOp('-')) {
            const op = this.t[this.i++].value;
            const r = this.term();
            v = op === '+' ? v + r : v - r;
        }
        return v;
    }

    // term := unary (('*'|'/'|implicit) unary)*      2(3+4), 2pi, 3 sqrt(4)
    term() {
        let v = this.unary();
        for (;;) {
            if (this.isOp('*') || this.isOp('/')) {
                const op = this.t[this.i++].value;
                const r = this.unary();
                v = op === '*' ? v * r : v / r;
            } else if (this.isOp('%') && this.t[this.i + 1] && this._startsOperand(this.t[this.i + 1])) {
                // a % b with an operand after it: modulo
                this.i++;
                v %= this.unary();
            } else if (this.peek() && this._startsOperand(this.peek()) && this.peek().type !== 'num') {
                v *= this.unary();
            } else {
                return v;
            }
        }
    }

    _startsOperand(tok) {
        return tok.type === 'num' || tok.type === 'name' || (tok.type === 'op' && tok.value === '(');
    }

    unary() {
        if (this.isOp('-')) {
            this.i++;
            return -this.unary();
        }
        if (this.isOp('+')) {
            this.i++;
            return this.unary();
        }
        return this.power();
    }

    // power := postfix ('^' unary)?    right-associative, -2^2 = -4
    power() {
        const base = this.postfix();
        if (this.isOp('^')) {
            this.i++;
            return base ** this.unary();
        }
        return base;
    }

    // postfix := primary ('!' | '%')*   (a trailing % means percent)
    postfix() {
        let v = this.primary();
        for (;;) {
            if (this.isOp('!')) {
                this.i++;
                v = factorial(v);
            } else if (this.isOp('%') && !(this.t[this.i + 1] && this._startsOperand(this.t[this.i + 1]))) {
                this.i++;
                v /= 100;
            } else {
                return v;
            }
        }
    }

    primary() {
        const tok = this.t[this.i++];
        if (!tok)
            throw new Error('unexpected end');
        if (tok.type === 'num')
            return tok.value;
        if (tok.type === 'op' && tok.value === '(') {
            const v = this.expr();
            if (this.peek())
                this.expect(')');
            // a missing closing bracket at the very end is forgiven while typing
            return v;
        }
        if (tok.type === 'name') {
            if (tok.value in CONSTANTS)
                return CONSTANTS[tok.value];
            if (tok.value in FUNCTIONS) {
                const arg = this.isOp('(') ? this.primary() : this.unary();
                return FUNCTIONS[tok.value](arg);
            }
        }
        throw new Error(`unexpected ${tok.value}`);
    }
}

/**
 * @param {string} text what the user typed
 * @returns {number|null} the value, or null when the text is not a calculation
 */
export function evaluate(text) {
    text = text.trim().replace(/=$/, '').trim();
    if (!text)
        return null;
    const tokens = tokenize(text);
    if (!tokens?.length)
        return null;
    // a plain number or a lone word is a search, not a sum
    const hasOp = tokens.some(t => t.type === 'op' && t.value !== '(' && t.value !== ')');
    const hasFn = tokens.some(t => t.type === 'name' && t.value in FUNCTIONS);
    const hasConst = tokens.length > 1 && tokens.some(t => t.type === 'name' && t.value in CONSTANTS);
    if (!hasOp && !hasFn && !hasConst)
        return null;
    if (tokens.some(t => t.type === 'name' && !(t.value in FUNCTIONS) && !(t.value in CONSTANTS)))
        return null;
    try {
        const p = new Parser(tokens);
        const v = p.expr();
        if (p.i !== tokens.length || !Number.isFinite(v))
            return null;
        return v;
    } catch {
        return null;
    }
}

/**
 * @param {number} v a result from evaluate()
 * @returns {string} up to 12 significant digits, thousands grouped
 */
export function format(v) {
    if (Object.is(v, -0))
        v = 0;
    const abs = Math.abs(v);
    if (abs !== 0 && (abs >= 1e15 || abs < 1e-9))
        return v.toPrecision(10).replace(/\.?0+e/, 'e').replace('e+', 'e');
    const rounded = Number(v.toPrecision(12));
    return rounded.toLocaleString('en-US', {maximumFractionDigits: 10, useGrouping: true});
}
