import type { Options } from 'rehype-katex';
// Registers \ce{…} and \pu{…} (chemistry) on the same KaTeX instance rehype-katex uses
import 'katex/contrib/mhchem';

interface MacroToken {
  text: string;
}
/** The part of KaTeX's macro context used below. */
interface MacroContext {
  future: () => MacroToken;
  popToken: () => MacroToken;
  consumeSpaces: () => void;
  consumeArgs: (count: number) => MacroToken[][];
}

const nextIs = (ctx: MacroContext, ch: string) => {
  ctx.consumeSpaces();
  return ctx.future().text === ch;
};

/** KaTeX hands arguments over as reversed token lists. */
const readArg = (ctx: MacroContext) =>
  ctx.consumeArgs(1)[0].slice().reverse().map((t) => t.text).join(' ');

const readOptional = (ctx: MacroContext) => {
  if (!nextIs(ctx, '[')) return '';
  ctx.popToken();
  let text = '';
  while (ctx.future().text !== ']' && ctx.future().text !== 'EOF') text += `${ctx.popToken().text} `;
  if (ctx.future().text === ']') ctx.popToken();
  return text.trim();
};

/** \dv{x}, \dv{f}{x}, \dv[2]{f}{x} and the partial versions. */
const derivative = (d: string) => (ctx: MacroContext) => {
  const order = readOptional(ctx);
  const first = readArg(ctx);
  const second = nextIs(ctx, '{') ? readArg(ctx) : null;
  const pow = order ? `^{${order}}` : '';
  return second === null
    ? `\\frac{${d}${pow}}{${d} {${first}}${pow}}`
    : `\\frac{${d}${pow} {${first}}}{${d} {${second}}${pow}}`;
};

const quantity = (ctx: MacroContext) => {
  if (!nextIs(ctx, '{')) return ''; // \qty( … ) : the brackets themselves are enough
  const value = readArg(ctx);
  return nextIs(ctx, '{') ? `{${value}}\\,\\mathrm{${readArg(ctx)}}` : `\\left\\{${value}\\right\\}`;
};

/** Blackboard bold exists for letters only; the common \mathds{1} falls back to bold. */
const blackboard = (ctx: MacroContext) => {
  const arg = readArg(ctx);
  return /^[A-Z ]+$/.test(arg) ? `\\mathbb{${arg}}` : `\\mathbf{${arg}}`;
};

const operators = [
  'sech', 'csch', 'arccot', 'arcsec', 'arccsc', 'arsinh', 'arcosh', 'artanh', 'sgn', 'sign', 'lcm', 'diag',
  'rank', 'tr', 'Tr', 'Var', 'Cov', 'proj', 'erf', 'Res',
];

const units: Record<string, string> = {
  meter: 'm', metre: 'm', second: 's', gram: 'g', kilogram: 'kg', newton: 'N', joule: 'J', watt: 'W',
  volt: 'V', ampere: 'A', kelvin: 'K', hertz: 'Hz', pascal: 'Pa', ohm: '\\Omega', mole: 'mol', radian: 'rad',
  coulomb: 'C', farad: 'F', tesla: 'T', henry: 'H', liter: 'L', litre: 'L', minute: 'min', hour: 'h',
  electronvolt: 'eV', celsius: '{}^{\\circ}C', degreeCelsius: '{}^{\\circ}C', percent: '\\%',
  kilo: 'k', mega: 'M', giga: 'G', centi: 'c', milli: 'm', micro: '\\mu ', nano: 'n', pico: 'p',
  per: '/', squared: '^{2}', cubed: '^{3}',
};

const macros: Record<string, unknown> = {
  // Derivatives & vector calculus (physics package)
  '\\dv': derivative('\\mathrm{d}'),
  '\\pdv': derivative('\\partial'),
  '\\dd': '\\mathrm{d}',
  '\\grad': '\\nabla',
  '\\curl': '\\nabla\\times',
  '\\divergence': '\\nabla\\cdot',
  '\\laplacian': '\\nabla^{2}',
  '\\abs': '\\left|#1\\right|',
  '\\norm': '\\left\\lVert #1\\right\\rVert',
  '\\qty': quantity,
  '\\eval': '\\left.#1\\right|',
  '\\ev': '\\left\\langle #1\\right\\rangle',
  '\\expval': '\\left\\langle #1\\right\\rangle',
  '\\comm': '\\left[#1,#2\\right]',
  '\\order': '\\mathcal{O}\\left(#1\\right)',
  '\\vb': '\\mathbf{#1}',
  '\\va': '\\vec{\\mathbf{#1}}',
  '\\vu': '\\hat{\\mathbf{#1}}',
  // Units (siunitx package)
  '\\SI': '{#1}\\,\\mathrm{#2}',
  '\\si': '\\mathrm{#1}',
  '\\unit': '\\mathrm{#1}',
  '\\num': '{#1}',
  '\\ang': '{#1}^{\\circ}',
  // Symbols & document commands
  '\\mathds': blackboard,
  '\\mathbbm': blackboard,
  '\\hdots': '\\ldots',
  '\\textdegree': '\\degree',
  '\\nicefrac': '{}^{#1}\\!/_{#2}',
  '\\sfrac': '{}^{#1}\\!/_{#2}',
  '\\label': '\\@secondoftwo{#1}{}',
  '\\eqref': '\\text{(#1)}',
  '\\ref': '\\text{#1}',
  '\\intertext': '\\text{#1}\\\\',
  '\\shortintertext': '\\text{#1}\\\\',
};
for (const op of operators) macros[`\\${op}`] = `\\operatorname{${op}}`;
for (const [name, symbol] of Object.entries(units)) macros[`\\${name}`] = symbol;

/** Shared by the chat, the phone companion and PDF export. */
export const katexOptions: Options = {
  strict: false,
  // An unknown command keeps the normal text colour instead of painting the answer red
  errorColor: 'currentColor',
  macros: macros as Options['macros'],
};
