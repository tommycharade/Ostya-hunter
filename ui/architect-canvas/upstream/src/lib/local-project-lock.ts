const projectLock = "ostya.local.projects.v1";
export const localProjectCommitted = "ostya.local-project-committed";

let database: Promise<IDBDatabase> | undefined;
function layoutDatabase() {
  database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open("ostya-local-layouts",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("layouts");
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  }).catch(error=>{database=undefined;throw error;});
  return database;
}

export async function localProjectTransaction<T>(storageKey:string,update:(raw:string|null,write:(raw:string|null)=>void)=>T):Promise<T> {
  if (navigator.locks?.request) {
    return navigator.locks.request(projectLock,()=>update(localStorage.getItem(storageKey),raw=>{
      if (raw===null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey,raw);
    }));
  }
  const db=await layoutDatabase();
  return new Promise<T>((resolve,reject)=>{
    const tx=db.transaction("layouts","readwrite");
    const store=tx.objectStore("layouts");
    const read=store.get(storageKey);
    let result:T,error:unknown;
    read.onsuccess=()=>{
      try {
        // The same IndexedDB write transaction serializes project writes
        // and layout saves when Web Locks are unavailable.
        result=update(typeof read.result==="string"?read.result:localStorage.getItem(storageKey),bytes=>{
          if (bytes===null) store.delete(storageKey);
          else store.put(bytes,storageKey);
        });
      } catch (e) { error=e; tx.abort(); }
    };
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(error??tx.error??new Error("Local storage could not complete the save."));
  });
}
