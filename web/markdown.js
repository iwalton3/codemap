/**
 * `<md-content text>`: markdown as templates, not as an HTML string.
 *
 * `marked` is used for its token tree only, and each token becomes an `html` template, so the
 * framework escapes every text and checks every address. No text is trusted, whoever wrote it:
 * a pull request's prose and an agent's node body render the same way.
 *
 * HTML in the source is text. In these documents it is nearly always code (`List<T>`), which
 * an HTML renderer drops from the page.
 *
 * `raw()` appears once, for highlighted code: `highlight` returns escaped text in spans.
 */
import { defineComponent, Component, html, each, raw } from './vendor/vdx/framework.js';
import { highlight } from './reading.js';

const none = () => undefined;
/** Without its two HTML rules, marked reads `<` as text. */
const md = window.marked && new window.marked.Marked({ tokenizer: { html: none, tag: none } });

// marked gives token text HTML-escaped, and leaves `&copy;` as written. An inert document
// decodes both: nothing in it loads or runs.
const inert = document.implementation.createHTMLDocument('').createElement('div');
/** @param {string} text */
const decode = (text) => {
  if (!text.includes('&')) return text;
  inert.innerHTML = `<i title="${text.replace(/"/g, '&quot;')}"></i>`;
  return /** @type {HTMLElement} */ (inert.firstChild).title;
};

const SAFE = new Set(['http:', 'https:', 'mailto:']);
/** The address, or null where it is no link to follow. @param {string} href */
const address = (href) => {
  try {
    const url = encodeURI(decode(href)).replace(/%25/g, '%');   // as marked's own renderer writes it
    return SAFE.has(new URL(url, window.location.href).protocol) ? url : null;
  } catch { return null; }
};

/** @param {MdToken[] | undefined} tokens */
const inline = (tokens) => each(tokens || [], inlineToken);

/** @param {MdToken} t */
function inlineToken(t) {
  switch (t.type) {
    case 'strong': return html`<strong>${inline(t.tokens)}</strong>`;
    case 'em': return html`<em>${inline(t.tokens)}</em>`;
    case 'del': return html`<del>${inline(t.tokens)}</del>`;
    case 'codespan': return html`<code>${decode(t.text)}</code>`;
    case 'br': return html`<br>`;
    case 'link': {
      const url = address(t.href);
      return url === null ? html`${inline(t.tokens)}`
        : html`<a href="${url}" title="${t.title ? decode(t.title) : null}">${inline(t.tokens)}</a>`;
    }
    case 'image': {
      const url = address(t.href);
      return url === null ? html`${decode(t.text)}`
        : html`<img src="${url}" alt="${decode(t.text)}" title="${t.title ? decode(t.title) : null}">`;
    }
    default: return t.tokens ? html`${inline(t.tokens)}` : html`${decode(t.text ?? t.raw)}`;
  }
}

/** @param {MdToken} t */
function heading(t) {
  const text = inline(t.tokens);
  switch (t.depth) {
    case 1: return html`<h1>${text}</h1>`;
    case 2: return html`<h2>${text}</h2>`;
    case 3: return html`<h3>${text}</h3>`;
    case 4: return html`<h4>${text}</h4>`;
    case 5: return html`<h5>${text}</h5>`;
    default: return html`<h6>${text}</h6>`;
  }
}

/** @param {MdToken} t */
function code(t) {
  const lang = /^\S*/.exec(t.lang || '')?.[0];
  const text = t.text.replace(/\n$/, '') + '\n';
  const markup = !lang && window.hljs ? window.hljs.highlightAuto(text).value
    : highlight(text, window.hljs?.getLanguage(lang || '') ? lang : 'plaintext');
  return html`<pre><code class="hljs">${raw(markup)}</code></pre>`;
}

/** @param {MdToken} item */
const listItem = (item) => html`<li>${item.task ? html`<input type="checkbox" disabled checked="${!!item.checked}"> ` : ''}${blocks(item.tokens, !!item.loose)}</li>`;

/** @param {MdCell} cell @param {string | null} align */
const th = (cell, align) => html`<th align="${align}">${inline(cell.tokens)}</th>`;
/** @param {MdCell} cell @param {string | null} align */
const td = (cell, align) => html`<td align="${align}">${inline(cell.tokens)}</td>`;

/** @param {MdToken[] | undefined} tokens @param {boolean} [loose] - whether bare text is a paragraph */
const blocks = (tokens, loose = true) => each((tokens || []).filter((t) => t.type !== 'space' && t.type !== 'def'), (t) => {
  switch (t.type) {
    case 'heading': return heading(t);
    case 'paragraph': return html`<p>${inline(t.tokens)}</p>`;
    case 'code': return code(t);
    case 'blockquote': return html`<blockquote>${blocks(t.tokens)}</blockquote>`;
    case 'hr': return html`<hr>`;
    case 'list': return t.ordered
      ? html`<ol start="${t.start === 1 ? null : t.start}">${each(t.items || [], listItem)}</ol>`
      : html`<ul>${each(t.items || [], listItem)}</ul>`;
    case 'table': return html`<table>
      <thead><tr>${each(t.header || [], (c, i) => th(c, t.align?.[i] ?? null))}</tr></thead>
      <tbody>${each(t.rows || [], (row) => html`<tr>${each(row, (c, i) => td(c, t.align?.[i] ?? null))}</tr>`)}</tbody>
    </table>`;
    default: return loose ? html`<p>${inlineToken(t)}</p>` : inlineToken(t);
  }
});

class MdContent extends Component {
  static props = { text: '' };
  template() {
    const text = this.props.text || '';
    return html`<div class="md">${md ? blocks(md.lexer(text)) : text}</div>`;
  }
}
defineComponent('md-content', MdContent);
