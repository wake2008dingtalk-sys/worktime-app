/* ===================== IndexedDB 持久化（应对 APK 重装 localStorage 被清空）==================== */
function openIDB() {
  return new Promise(function(resolve, reject) {
    const req = indexedDB.open("worktime_db", 1);
    req.onupgradeneeded = function(e) {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("data")) db.createObjectStore("data");
    };
    req.onsuccess = function(e) { resolve(e.target.result); };
    req.onerror = function(e) { reject(e); };
  });
}
function idbGet(key) {
  return openIDB().then(function(db) {
    return new Promise(function(resolve, reject) {
      const tx = db.transaction("data", "readonly");
      const store = tx.objectStore("data");
      const req = store.get(key);
      req.onsuccess = function() { resolve(req.result); };
      req.onerror = function(e) { reject(e); };
    });
  });
}
function idbSet(key, value) {
  return openIDB().then(function(db) {
    return new Promise(function(resolve, reject) {
      const tx = db.transaction("data", "readwrite");
      const store = tx.objectStore("data");
      const req = store.put(value, key);
      req.onsuccess = function() { resolve(); };
      req.onerror = function(e) { reject(e); };
    });
  });
}

