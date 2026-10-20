const KEY='song-timeline-unsaved-forms-v1';
function read(storage){try{return JSON.parse(storage?.getItem(KEY)||'{}')||{};}catch{return {};}}
export function rememberRevisionForm(storage,id,baseline,form){
 if(!id)return;
 const entries=read(storage);entries[id]={baseline,form};
 try{storage?.setItem(KEY,JSON.stringify(entries));}catch{/* Form remains in memory if storage is unavailable. */}
}
export function recalledRevisionForm(storage,id,baseline){
 const entry=read(storage)[id];return entry?.baseline===baseline?entry.form:null;
}
export function forgetRevisionForm(storage,id){const entries=read(storage);delete entries[id];try{storage?.setItem(KEY,JSON.stringify(entries));}catch{}}
