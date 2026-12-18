// Deterministic, offline answers. Unrecognized requests belong to the chat model.
(() => {
  'use strict';
  const money = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const number = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 10 });
  const format = (n, rupees) => rupees ? '₹' + money.format(n) : number.format(n);
  const safe = n => Number.isFinite(n) && Math.abs(n) <= 1e12;

  function arithmetic(input) {
    if (input.length > 240) return null;
    const rupees = /₹|\binr\b|\brupees\b/i.test(input);
    let q = input.toLowerCase().replace(/^(?:what is|what's|calculate|compute|evaluate)\s+/, '')
      .replace(/[?.!]+$/, '').replace(/\b(?:inr|rupees)\b/g, '').replace(/₹/g, '')
      .replace(/\s+/g, ' ').trim();
    if (q.includes(',') && q.split(/\s|[+*/%-]/).some(n => n.includes(',') &&
      !/^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d+)?$/.test(n))) return null;
    q = q.replace(/,/g, '');
    const split = q.match(/^(?:split )?(?:a |the )?(?:bill of )?(\d+(?:\.\d+)?)(?: bill)?(?: (?:after|with) (?:a )?(\d+(?:\.\d+)?)%\s*(?:discount|off))?(?: split)? (?:among|between|across|for) (\d+)(?: people| friends| persons)?$/);
    if (split && /\bsplit\b/.test(q)) {
      const total = Number(split[1]), rate = Number(split[2] || 0), count = Number(split[3]);
      if (!safe(total) || rate > 100 || count < 1 || count > 100000) return null;
      const cents = Math.round(total * (100 - rate));
      const each = Math.floor(cents / count), extra = cents % count;
      const part = n => format(n / 100, rupees);
      return extra === 0 ? part(each) + ' each.' :
        extra + ' pay ' + part(each + 1) + ' each and ' + (count - extra) + ' pay ' + part(each) + ' each.';
    }
    const pct = q.match(/^(\d+(?:\.\d+)?)%\s*(of|off) (\d+(?:\.\d+)?)$/);
    const discount = q.match(/^(\d+(?:\.\d+)?) (?:after|with) (?:a )?(\d+(?:\.\d+)?)%\s*(?:discount|off)$/);
    if (pct || discount) {
      const base = Number(pct ? pct[3] : discount[1]), rate = Number(pct ? pct[1] : discount[2]);
      const off = discount || pct[2] === 'off';
      if (!safe(base) || (off && rate > 100)) return null;
      const result = base * (off ? 100 - rate : rate) / 100;
      return safe(result) ? format(result, rupees) : null;
    }
    q = q.replace(/\bplus\b/g, '+').replace(/\bminus\b/g, '-').replace(/\bdivided by\b|÷/g, '/')
      .replace(/\btimes\b|\bmultiplied by\b|×|x/g, '*').replace(/\s*([-+*/])\s*/g, '$1');
    if (!/^-?\d+(?:\.\d+)?(?:[+*/-]\d+(?:\.\d+)?)+$/.test(q)) return null;
    const tokens = q.match(/\d+(?:\.\d+)?|[+*/-]/g);
    let sum = 0, term = tokens[0] === '-' ? -Number(tokens[1]) : Number(tokens[0]);
    for (let i = tokens[0] === '-' ? 2 : 1; i < tokens.length; i += 2) {
      const op = tokens[i], n = Number(tokens[i + 1]);
      if (!safe(n) || !safe(term)) return null;
      if (op === '/' && n === 0) return 'Division by zero is undefined.';
      if (op === '*' || op === '/') term = op === '*' ? term * n : term / n;
      else { sum += term; term = op === '+' ? n : -n; }
    }
    return safe(sum + term) ? format(sum + term, rupees) : null;
  }

  const words = line => new Set(line.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
  function excerpts(question, sources) {
    const [head, ...rest] = question.split(/[:\n]/);
    const summary = /^(?:summari[sz]e|summary of|key points from|tl;dr)\b/i.test(head);
    const query = head.match(/^(?:find|search(?: for)?|look up|where is|what do (?:my|the) (?:files|notes) say about)\s+(.+?)\s*(?:in (?:my |the )?(?:project|files?|notes|documents?))?[?.!]*$/i);
    if (!summary && !query) return null;
    const pasted = question.slice(head.length + 1).trim();
    let docs = pasted ? [{name:'Pasted text', text:pasted}] : sources;
    if (summary && !pasted) {
      const name = head.replace(/^(?:summari[sz]e|summary of|key points from|tl;dr)\s*/i, '').trim().toLowerCase();
      if (name && !/^(?:(?:this|these|my|the|all|our|project)\s*)*(?:files?|notes?|documents?|project|text)?[?.!]*$/.test(name))
        docs = docs.filter(d => d.name.toLowerCase() === name);
    }
    const terms = query ? [...words(query[1])] : [];
    if (!summary && !terms.length) return null;
    const found = [];
    for (const doc of docs) {
      const lines = String(doc.text || '').split(/[\r\n]+|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
      let count = 0;
      for (const line of lines) {
        if (!summary && !terms.every(t => words(line).has(t))) continue;
        found.push('• ' + doc.name + ' — ' + (line.length > 340 ? line.slice(0, 340) + '…' : line));
        if (found.length >= 8 || ++count >= 3) break;
      }
      if (found.length >= 8) break;
    }
    return found.length ? (summary ? 'Opening excerpts' : 'Matching excerpts') + '\n' + found.join('\n') : null;
  }

  window.CrayonQuick = (question, sources = []) => {
    const q = String(question || '').trim();
    const tasks = q.match(/^(?:(?:make|create|build)(?: me)? (?:a )?)?(?:checklist|to-do list|task list)(?: from (?:these |my )?notes)?\s*[:\n]\s*([\s\S]+)$/i);
    if (tasks) {
      const items = tasks[1].split(/[;\r\n]+/).map(s => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
      return items.length ? items.map(s => '☐ ' + s).join('\n') : null;
    }
    return arithmetic(q) || excerpts(q, sources);
  };
})();
