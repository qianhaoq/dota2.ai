import {strict as assert} from 'node:assert';

// Walk the JSON once. Serializing the entire corpus again to match quoted
// keys kept a second large copy alive while scanning millions of coordinates.
// Check decoded keys, including escaped punctuation, separately from values.
const privateKey=/account|personaname|playername|nickname|realname|email|steam|avatar|profile|history|api_?key|password|authorization|token|credential|address|replay_?salt|signed_url|chat|auth_key/i;
const unapproved=/^(?:name|player|players|user|url|salt|ip|trace|raw|headers|persona|cookie|logs|prompts|dem|playback|recording)$/i;
const privateValue=/https?:\/\/|7656119\d{10}|Bearer\s+|\.dem(?:\.bz2)?(?:"|$)/i;

export function checkPublicFields(data) {
  const checked=new Set();
  function visit(v) {
    if (v==null) return;
    if (typeof v==='string') {
      if (privateValue.test(v)) assert.fail('Private value in publication');
      return;
    }
    if (typeof v==='number') {
      if (Math.abs(v)>=1e16 && privateValue.test(String(v))) assert.fail('Private value in publication');
      return;
    }
    if (typeof v==='boolean') return;
    if (typeof v!=='object' || typeof v.toJSON==='function') assert.fail('Unapproved field in publication');
    if (Array.isArray(v)) {
      for (let i=0; i<v.length; i++) visit(v[i]);
      return;
    }
    for (const key of Object.keys(v)) {
      if (!checked.has(key)) {
        if (privateKey.test(key)) assert.fail('Private keys in publication');
        if (unapproved.test(key)) assert.fail('Unapproved field in publication');
        if (privateValue.test(key)) assert.fail('Private value in publication');
        checked.add(key);
      }
      visit(v[key]);
    }
  }
  visit(data);
}
