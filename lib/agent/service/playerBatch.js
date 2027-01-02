import { safeDossier, playerKey, recheckPlayers } from '../review/players.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../review/schema.js';

// The faster of two different primary reviews can finish on another server
// before the seat pass. On a later status read fill just the missing rows.
// Check the exact input digest retained by the primary, including model,
// build, snapshot, language and ten lists of event anchors. No trace fetch,
// new lease or model work on the read path.
export async function withBatchNotes(record,payload,read) {
  const ref=record?.player_batch, review=payload?.review;
  if(!ref || typeof ref.key!=='string' || !review || review.players?.length===10 ||
      !Number.isSafeInteger(Number(review.match_id)) || !['en','zh','es','ru'].includes(review.lang) ||
      record.primary_lang!==review.lang || record.translated_from ||
      payload.prompt_version!==DEEP_REVIEW_PROMPT_VERSION || process.env.DOTA2AI_PLAYER_NOTES==='0')return payload;
  const prefix='ten.'+Number(review.match_id)+'.'+review.lang+'.v'+DEEP_REVIEW_PROMPT_VERSION+'.';
  if(!ref.key.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(ref.key.slice(prefix.length)))return payload;
  try {
    const stored=await read(ref.key);
    const dossier=stored?.dossier;
    if(!dossier || playerKey(dossier,review.lang,ref.model)!==ref.key ||
        !dossier.rows.some(r=>r.hero===review.hero)) return payload;
    const current=recheckPlayers(review.players,dossier,review.lang);
    const extra=recheckPlayers(stored.players,dossier,review.lang).filter(n=>!current.some(c=>c.hero===n.hero));
    if(!extra.length)return payload;
    const filled={...review,players:[...current,...extra].sort((a,b)=>a.slot-b.slot)};
    return {...payload,review:filled,...(payload.reviews?{reviews:{...payload.reviews,[review.lang]:filled}}:{})};
  } catch {return payload;}
}

/**
 * One shared seat pass, piggybacked on an already-admitted review. Unlike a
 * separate task it can never make a model request on its own. A second seat
 * may run its deep dive concurrently, then join the first batch. A reader
 * can't create a lease. BYOK requests don't enter this module.
 */
export function createPlayerBatch({read,write,acquire,release}) {
  const pending=new Map();
  return async function begin(trace,lang,model) {
    const dossier=safeDossier(trace);
    if(!dossier)return null;
    const key=playerKey(dossier,lang,model);
    const checked=notes=>recheckPlayers(notes,dossier,lang);
    const stored=async()=>{
      try { return checked((await read(key))?.players); } catch { return []; }
    };
    const cached=await stored();
    if(cached.length===10)return {input:{dossier,notes:cached}};
    const ref={key,model};
    const follower=promise=>({
      ref,
      input:{dossier,busy:true,notes:cached},
      async finish(review,signal) {
        if(!review || signal.aborted)return;
        if(promise) {
          let cancel;
          try {
            const aborted=new Promise(resolve=>{cancel=()=>resolve(null);signal.addEventListener('abort',cancel,{once:true});});
            const notes=await Promise.race([promise,aborted]);
            if(notes?.length && !signal.aborted)review.players=notes;
          } finally { signal.removeEventListener('abort',cancel); }
          return;
        }
        const notes=await stored();
        if(notes.length && !signal.aborted)review.players=notes;
      },
    });
    if(pending.has(key))return follower(pending.get(key));
    let resolve;
    const done=new Promise(r=>{resolve=r;});
    pending.set(key,done);
    const clear=notes=>{resolve(notes);pending.delete(key);};
    let claim;
    try { claim=await acquire(key); }
    catch {clear(null);return {ref,input:{dossier,notes:cached}};}
    if(!claim?.acquired){clear(null);return follower(null);}
    let closed=false;
    return {
      ref,
      input:{dossier,notes:cached},
      async finish(review,signal) {
        if(closed)return;
        closed=true;
        let notes=null;
        try {
          if(review && !signal.aborted) {
            notes=checked(review.players);
            if(notes.length>cached.length) await write(key,{dossier,players:notes});
          }
        } catch { /* the verified seat review survives a missing optional cache */ }
        finally {
          clear(notes);
          try {await release(key,claim);} catch { /* expiring optional lease */ }
        }
      },
    };
  };
}
