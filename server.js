process.env.TZ = 'America/Monterrey';
const MX_TZ = 'America/Monterrey';
function getMxDateISO(d = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: MX_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch (e) {
    return d.toISOString().slice(0, 10);
  }
}
function getMxDateSlash(d = new Date()) {
  try {
    return d.toLocaleDateString('es-MX', { timeZone: MX_TZ });
  } catch (e) {
    return d.toLocaleDateString('es-MX');
  }
}
function getMxTimeStr(d = new Date(), withSeconds = true) {
  try {
    return d.toLocaleTimeString('es-MX', {
      timeZone: MX_TZ,
      hour: '2-digit',
      minute: '2-digit',
      ...(withSeconds ? { second: '2-digit' } : {}),
      hour12: true
    });
  } catch (e) {
    return d.toLocaleTimeString('es-MX');
  }
}

let express, cors, multer, xlsx;
try {
    express = require('express');
} catch (e) {
    express = require('./almacen-app/node_modules/express');
}
try {
    cors = require('cors');
} catch (e) {
    cors = require('./almacen-app/node_modules/cors');
}
try {
    multer = require('multer');
} catch (e) {
    multer = require('./almacen-app/node_modules/multer');
}
try {
    xlsx = require('xlsx');
} catch (e) {
    xlsx = require('./almacen-app/node_modules/xlsx');
}
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 8080;

app.use(cors());

// Compresión HTTP gzip nativa (res.send/res.json + caché en memoria para archivos estáticos .html/.js/.css)
const staticGzipCache = new Map();

function getCachedGzipFile(absPath) {
    try {
        if (!fs.existsSync(absPath)) return null;
        const st = fs.statSync(absPath);
        if (!st.isFile()) return null;
        const cached = staticGzipCache.get(absPath);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached;
        const raw = fs.readFileSync(absPath);
        const gz = zlib.gzipSync(raw, { level: 6 });
        const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
        const entry = { mtimeMs: st.mtimeMs, size: st.size, rawLen: raw.length, gz, etag };
        staticGzipCache.set(absPath, entry);
        return entry;
    } catch (e) {
        return null;
    }
}

function sendCompressedStaticFile(req, res, absPath, cacheControlHeader) {
    const entry = getCachedGzipFile(absPath);
    if (!entry) return false;
    const ext = path.extname(absPath).toLowerCase();
    const ctMap = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.mjs': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml'
    };
    res.setHeader('Content-Type', ctMap[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', cacheControlHeader);
    res.setHeader('ETag', entry.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === entry.etag) {
        res.status(304).end();
        return true;
    }
    const ae = String(req.headers['accept-encoding'] || '');
    if (/\bgzip\b/i.test(ae) && entry.rawLen >= 1024) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(entry.gz.length));
        res.status(200).end(entry.gz);
        return true;
    }
    return false;
}

function gzipResponseMiddleware(req, res, next) {
    const ae = String(req.headers['accept-encoding'] || '');
    if (!/\bgzip\b/i.test(ae) || req.path === '/api/stream' || req.path.startsWith('/uploads/') || req.path.endsWith('/excel')) {
        return next();
    }
    const origSend = res.send.bind(res);
    res.send = function(body) {
        if (res.headersSent || body === undefined || body === null) return origSend(body);
        if (res.getHeader('Content-Encoding')) return origSend(body);
        const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
        const isTextBody = typeof body === 'string' || ct.includes('application/json') || ct.includes('text/') || ct.includes('javascript') || ct.includes('svg+xml');
        if (!isTextBody) return origSend(body);
        const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
        if (buf.length < 1024) return origSend(body);
        zlib.gzip(buf, { level: 6 }, (err, gzBuf) => {
            if (err || res.headersSent) return origSend(body);
            if (!res.getHeader('Content-Type')) {
                res.setHeader('Content-Type', typeof body === 'string' && body.trimStart().startsWith('<') ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8');
            }
            res.setHeader('Content-Encoding', 'gzip');
            res.setHeader('Vary', 'Accept-Encoding');
            res.removeHeader('Content-Length');
            origSend(gzBuf);
        });
        return res;
    };
    next();
}
app.use(gzipResponseMiddleware);

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Anti-Caché estricto para todas las llamadas API
app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
    next();
});

const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '1d' }));
app.get('/uploads/:filename', async (req, res, next) => {
    try {
        const safeName = path.basename(String(req.params.filename || ''));
        if (!safeName) return next();
        const localPath = path.join(UPLOADS_DIR, safeName);
        if (fs.existsSync(localPath)) {
            return res.sendFile(localPath);
        }
        if (typeof dbERP !== 'undefined' && dbERP && typeof dbERP.obtenerArchivoUpload === 'function') {
            const record = await dbERP.obtenerArchivoUpload(safeName);
            if (record && record.buffer) {
                try {
                    if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
                    fs.writeFileSync(localPath, record.buffer);
                } catch (_) {}
                res.setHeader('Content-Type', record.mimeType || 'image/jpeg');
                res.setHeader('Cache-Control', 'public, max-age=86400');
                return res.send(record.buffer);
            }
        }
    } catch (e) {
        console.warn('[Uploads Fallback]', e.message);
    }
    return next();
});

// =========================================================
// MÓDULO DE PERSISTENCIA EN GOOGLE CLOUD FIRESTORE
// =========================================================
let cloudSync = null;
try {
    cloudSync = require('./cloud_sync');
    console.log(' [Server] Módulo cloud_sync cargado exitosamente.');
} catch (e) {
    console.warn(' [Server] Error cargando cloud_sync:', e.message);
}
let dbERP = null;
try {
    dbERP = require('./database');
    console.log(' [Server] Módulo database (ERP PostgreSQL & Dual-Storage) cargado exitosamente.');
} catch (e) {
    console.warn(' [Server] Error cargando database:', e.message);
}
let almacenAppModule = null;

// =========================================================
// AUTO-CORRECCIÓN INTELIGENTE DE ARCHIVOS DESPLAZADOS EN GITHUB
// =========================================================
try {
    const mainIndex = path.join(__dirname, 'index.html');
    const index1 = path.join(__dirname, 'index (1).html');
    if (fs.existsSync(index1)) {
        const statMain = fs.existsSync(mainIndex) ? fs.statSync(mainIndex) : null;
        if (!statMain || statMain.size < 10000) {
            console.log(' [Auto-Fix] Restaurando Taller Pro: index (1).html -> index.html');
            fs.copyFileSync(index1, mainIndex);
        }
    }

    const targetAssetsDir = path.join(__dirname, 'almacen_dist', 'assets');
    if (!fs.existsSync(targetAssetsDir)) {
        fs.mkdirSync(targetAssetsDir, { recursive: true });
    }
    const rootFiles = fs.readdirSync(__dirname);
    rootFiles.forEach(f => {
        if (f.startsWith('index-') && (f.endsWith('.js') || f.endsWith('.css'))) {
            try {
                fs.copyFileSync(path.join(__dirname, f), path.join(targetAssetsDir, f));
                console.log(` [Auto-Fix] Asset copiado a almacen_dist/assets/${f}`);
            } catch(e) {}
        }
    });
} catch(e) {
    console.error('Error en auto-corrección de archivos:', e);
}

// Servir assets de Almacén desde almacen_dist/assets y raíz como respaldo (con gzip cacheado y caché largo)
app.use(['/almacen/assets', '/assets'], (req, res, next) => {
    const cleanFile = path.basename(String(req.path || ''));
    if (cleanFile && /\.(js|mjs|css|svg)$/i.test(cleanFile)) {
        const pDist = path.join(__dirname, 'almacen_dist', 'assets', cleanFile);
        const pRoot = path.join(__dirname, cleanFile);
        if (sendCompressedStaticFile(req, res, pDist, 'public, max-age=604800, immutable')) return;
        if (sendCompressedStaticFile(req, res, pRoot, 'public, max-age=3600')) return;
    }
    next();
});
app.use('/almacen/assets', express.static(path.join(__dirname, 'almacen_dist', 'assets'), { maxAge: '7d', immutable: true }));
app.use('/almacen/assets', express.static(__dirname, { maxAge: '1h' }));
app.use('/assets', express.static(path.join(__dirname, 'almacen_dist', 'assets'), { maxAge: '7d', immutable: true }));
app.use('/assets', express.static(__dirname, { maxAge: '1h' }));

// =========================================================
// INTEGRACIÓN UNIFICADA: ALMACÉN CENTRAL CESS
// =========================================================
try {
    // let almacenAppModule;

    if (fs.existsSync(path.join(__dirname, 'almacen_backend.js'))) {
        almacenAppModule = require('./almacen_backend');
    } else if (fs.existsSync(path.join(__dirname, 'almacen-app', 'server.js'))) {
        almacenAppModule = require('./almacen-app/server');
    }
    if (almacenAppModule) {
        app.use(almacenAppModule);
        console.log(' [Unified Suite] Almacén Central montado exitosamente en /almacen y /api/*');
    }
} catch (errAlm) {
    console.error(' [Unified Suite] Error montando Almacén Central:', errAlm.message);
}

// Servir frontend de Almacén Central en /almacen
const ALMACEN_DIST = fs.existsSync(path.join(__dirname, 'almacen_dist'))
    ? path.join(__dirname, 'almacen_dist')
    : (fs.existsSync(path.join(__dirname, 'almacen-app', 'frontend', 'dist'))
        ? path.join(__dirname, 'almacen-app', 'frontend', 'dist')
        : null);

const ALMACEN_GUARDIAN_SNIPPET = `
<script id="cess-almacen-guardian">
(function() {
  const VAULT_MOVS_KEY = 'cess_almacen_vault_movimientos_v2';
  const VAULT_CAT_KEY = 'cess_almacen_vault_catalog_v2';
  let isRestoring = false;

  const originalFetch = window.fetch;
  window.fetch = async function(...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url ? args[0].url : '');
      const method = (args[1] && args[1].method ? args[1].method : 'GET').toUpperCase();

      if (url.includes('/api/bitacora') && method === 'GET') {
        try {
          const clone = response.clone();
          const data = await clone.json();
          const list = Array.isArray(data) ? data : (data && Array.isArray(data.movimientos) ? data.movimientos : null);
          if (list && list.length > 0) {
            handleServerMovimientos(list);
            const getT = m => {
              if (m.timestamp) { const t = new Date(m.timestamp).getTime(); if (!isNaN(t)) return t; }
              if (m.id) { const match = String(m.id).match(/\b(?:mov|ajuste|sal|ent)_(\d{13})\b/); if (match) return parseInt(match[1], 10); }
              if (m.fecha) {
                let d = m.fecha;
                if (m.hora) {
                  let h = String(m.hora).trim().toLowerCase();
                  let isPM = h.includes('p.m.') || h.includes('pm');
                  let isAM = h.includes('a.m.') || h.includes('am');
                  let cleanH = h.replace(/[^\d:]/g, '');
                  let [hh, mm, ss] = cleanH.split(':').map(Number);
                  hh = hh || 0; mm = mm || 0; ss = ss || 0;
                  if (isPM && hh < 12) hh += 12;
                  if (isAM && hh === 12) hh = 0;
                  const t = new Date(d + 'T' + String(hh).padStart(2,'0') + ':' + String(mm).padStart(2,'0') + ':' + String(ss).padStart(2,'0')).getTime();
                  if (!isNaN(t)) return t;
                }
                const t = new Date(d).getTime();
                if (!isNaN(t)) return t;
              }
              return 0;
            };
            if (data.movimientos) {
              data.movimientos.sort((a, b) => getT(b) - getT(a));
            } else if (Array.isArray(data)) {
              data.sort((a, b) => getT(b) - getT(a));
            }
            return new Response(JSON.stringify(data), {
              status: response.status,
              statusText: response.statusText,
              headers: { 'Content-Type': 'application/json' }
            });
          }
        } catch(e) {}
      } else if (url.includes('/api/inventory') && method === 'GET') {
        const clone = response.clone();
        clone.json().then(data => {
          if (data && typeof data === 'object') {
            const cat = data.catalog || data.items || data;
            try { localStorage.setItem(VAULT_CAT_KEY, JSON.stringify(cat)); } catch(e) {}
          }
        }).catch(() => {});
      }
    } catch(e) {}
    return response;
  };

  async function handleServerMovimientos(serverMovs) {
    if (isRestoring) return;
    try {
      let localMovs = [];
      const stored = localStorage.getItem(VAULT_MOVS_KEY);
      if (stored) {
        localMovs = JSON.parse(stored);
      }

      if (serverMovs.length >= localMovs.length) {
        localStorage.setItem(VAULT_MOVS_KEY, JSON.stringify(serverMovs));
        updateGuardianBadge(serverMovs.length);
      } else if (serverMovs.length < localMovs.length) {
        isRestoring = true;
        const diff = localMovs.length - serverMovs.length;
        console.warn('[Guardián CESS] Servidor reiniciado sin datos recientes. Restaurando automáticamente ' + diff + ' movimientos desde este navegador...');
        showGuardianToast(' Guardián CESS: Se detectó reinicio en la nube. Restaurando automáticamente ' + diff + ' movimientos respaldados...', 'warning');

        let catalog = {};
        try {
          const catStr = localStorage.getItem(VAULT_CAT_KEY);
          if (catStr) catalog = JSON.parse(catStr);
        } catch(e) {}

        const res = await originalFetch('/api/almacen/restaurar-respaldo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            catalog: catalog,
            movimientos: localMovs
          })
        });

        if (res.ok) {
          showGuardianToast(' ¡Protección exitosa! Se restauraron ' + localMovs.length + ' movimientos en la nube sin pérdida.', 'success');
          setTimeout(() => {
            isRestoring = false;
            window.location.reload();
          }, 1500);
        } else {
          isRestoring = false;
        }
      }
    } catch(err) {
      console.error('[Guardián CESS Error]:', err);
      isRestoring = false;
    }
  }

  function injectGuardianUI() {
    if (document.getElementById('cess-guardian-widget')) return;
    const widget = document.createElement('div');
    widget.id = 'cess-guardian-widget';
    widget.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:99999;display:flex;align-items:center;gap:10px;background:rgba(15,23,42,0.92);backdrop-filter:blur(10px);border:1px solid rgba(217,119,6,0.4);border-radius:12px;padding:8px 14px;box-shadow:0 8px 30px rgba(0,0,0,0.5);font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#f8fafc;';
    widget.innerHTML = '<div style=\"display:flex;align-items:center;gap:6px;\"><span style=\"width:8px;height:8px;background:#10b981;border-radius:50%;display:inline-block;box-shadow:0 0 8px #10b981;\"></span><span id=\"guardian-status\" style=\"font-weight:700;color:#f59e0b;\"> Bóveda Blindada</span></div><button id=\"guardian-btn-backup\" style=\"background:#d97706;border:none;color:#fff;font-weight:800;font-size:11px;padding:4px 10px;border-radius:6px;cursor:pointer;display:flex;align-items:center;gap:4px;\"> Respaldo JSON</button>';
    document.body.appendChild(widget);

    document.getElementById('guardian-btn-backup').addEventListener('click', function() {
      window.location.href = '/api/almacen/descargar-respaldo';
    });
  }

  function updateGuardianBadge(count) {
    const el = document.getElementById('guardian-status');
    if (el) {
      el.textContent = ' ' + count + ' Movimientos Blindados';
    }
  }

  function showGuardianToast(msg, type) {
    const toast = document.createElement('div');
    toast.style.cssText = 'position:fixed;top:20px;left:50%;transform:translateX(-50%);z-index:999999;background:' + (type === 'success' ? '#065f46' : '#92400e') + ';color:#fff;padding:12px 20px;border-radius:8px;font-weight:700;font-size:14px;box-shadow:0 10px 30px rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.2);';
    toast.textContent = msg;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 4000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectGuardianUI);
  } else {
    injectGuardianUI();
  }
})();
</script>
`;

if (ALMACEN_DIST) {
    app.use('/almacen', express.static(ALMACEN_DIST, { index: false }));
    app.get(/^\/almacen(\/.*)?$/, (req, res, next) => {
        if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        const indexPath = path.join(ALMACEN_DIST, 'index.html');
        if (fs.existsSync(indexPath)) {
            let html = fs.readFileSync(indexPath, 'utf8');
            if (!html.includes('cess-almacen-guardian')) {
                html = html.replace('</body>', `${ALMACEN_GUARDIAN_SNIPPET}\n</body>`);
            }
            return res.send(html);
        }
        res.sendFile(indexPath);
    });
}

const DB_FILE = path.join(__dirname, 'taller_db.json');
const BITACORAS_FILE = path.join(__dirname, 'taller_bitacoras_historico.json');
const JORNADA_FILE = path.join(__dirname, 'taller_jornada_actual.json');
const EXCEL_FILE = path.join(__dirname, 'Taller Flotilla-v2.xlsx');
function getAlmacenDbPath() {
    const localAlm = path.join(__dirname, 'almacen-app', 'almacen_datos.json');
    const rootAlm = path.join(__dirname, 'almacen_datos.json');
    if (fs.existsSync(rootAlm) && fs.existsSync(localAlm)) {
        try {
            const rootData = JSON.parse(fs.readFileSync(rootAlm, 'utf8'));
            const localData = JSON.parse(fs.readFileSync(localAlm, 'utf8'));
            const rootCount = (rootData.movimientos || []).length;
            const localCount = (localData.movimientos || []).length;
            return (rootCount >= localCount) ? rootAlm : localAlm;
        } catch(e) {}
    }
    if (fs.existsSync(rootAlm)) return rootAlm;
    if (fs.existsSync(localAlm)) return localAlm;
    return rootAlm;
}
const ALMACEN_DB_FILE = getAlmacenDbPath();
const PREVENTIVOS_FILE = path.join(__dirname, 'taller_preventivos.json');
const RESCATES_FILE = path.join(__dirname, 'taller_rescates.json');
const TITULOS_COLUMNAS_FILE = path.join(__dirname, 'taller_config_columnas.json');
const REMOLQUES_FILE = path.join(__dirname, 'taller_remolques.json');
const ARCHIVADAS_FILE = path.join(__dirname, 'taller_unidades_archivadas.json');

function getUnidadesArchivadas() {
    if (!fs.existsSync(ARCHIVADAS_FILE)) return [];
    try {
        return JSON.parse(fs.readFileSync(ARCHIVADAS_FILE, 'utf8'));
    } catch(e) {
        return [];
    }
}

function saveUnidadesArchivadas(archivadas) {
    try {
        fs.writeFileSync(ARCHIVADAS_FILE, JSON.stringify(archivadas, null, 2), 'utf8');
        if (dbERP && typeof dbERP.guardarUnidadesArchivadasTaller === 'function') {
            dbERP.guardarUnidadesArchivadasTaller(archivadas).catch(e => {
                console.error('[ERP DB Save Archivadas Error]:', e.message);
            });
        }
        if (cloudSync && typeof cloudSync.pushTallerArchivadas === 'function') {
            cloudSync.pushTallerArchivadas(archivadas).catch(e => {
                console.error(' [CloudSync] Error sincronizando archivadas con Firestore:', e.message);
            });
        }
        return true;
    } catch(e) {
        return false;
    }
}

function getRemolques() {
    if (!fs.existsSync(REMOLQUES_FILE)) {
        return [];
    }
    try {
        return JSON.parse(fs.readFileSync(REMOLQUES_FILE, 'utf8'));
    } catch(e) {
        return [];
    }
}

function saveRemolques(remolques) {
    try {
        fs.writeFileSync(REMOLQUES_FILE, JSON.stringify(remolques, null, 2), 'utf8');
        if (cloudSync && typeof cloudSync.pushRemolquesData === 'function') {
            cloudSync.pushRemolquesData(remolques).catch(() => {});
        }
        if (dbERP && typeof dbERP.guardarRemolquesTaller === 'function') {
            dbERP.guardarRemolquesTaller(remolques).catch(e => {
                console.error('[ERP DB Save Remolques Error]:', e.message);
            });
        }
        broadcastSSE('remolques_updated', { remolques, count: remolques.length });
        return true;
    } catch(e) {
        return false;
    }
}

function getTitulosColumnas() {
    const defaultTitulos = {
        considerar: "A Considerar / Detecciones",
        mayor: "Reparación Mayor / Presupuesto",
        proceso: "En Reparación Activa",
        listo: "Listas para Entrega"
    };
    if (!fs.existsSync(TITULOS_COLUMNAS_FILE)) return defaultTitulos;
    try {
        return { ...defaultTitulos, ...JSON.parse(fs.readFileSync(TITULOS_COLUMNAS_FILE, 'utf8')) };
    } catch(e) {
        return defaultTitulos;
    }
}

function saveTitulosColumnas(titulos) {
    try {
        fs.writeFileSync(TITULOS_COLUMNAS_FILE, JSON.stringify(titulos, null, 2), 'utf8');
        return true;
    } catch(e) {
        return false;
    }
}

// =========================================================================
// SINCRONIZADOR EN TIEMPO REAL CON FIRESTORE (SISTEMA DE DIÉSEL CESS)
// =========================================================================
let ultimoSyncFirestore = 0;
let ultimoSyncHistorialFirestore = 0;
let ultimoErrorQuota429 = 0;
let syncFirestoreEnCurso = null;
let cachePreventivosFirestore = null;
let lastPreventivosHash = '';

function parseFechaPrevDMY(fStr) {
    const m = String(fStr || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return 0;
    const yy = m[3].length === 2 ? Number('20' + m[3]) : Number(m[3]);
    return Date.UTC(yy, Number(m[2]) - 1, Number(m[1]));
}

function seleccionarPreventivoMasReciente(actual, entrante) {
    if (!actual) return entrante;
    if (!entrante) return actual;
    const kmActA = Number(actual.km_actual) || 0;
    const kmActB = Number(entrante.km_actual) || 0;
    const kmAntA = Number(actual.km_mtto_anterior) || 0;
    const kmAntB = Number(entrante.km_mtto_anterior) || 0;
    const fA = parseFechaPrevDMY(actual.fecha_realizado);
    const fB = parseFechaPrevDMY(entrante.fecha_realizado);
    const tsA = Date.parse(actual.ultima_actualizacion || '') || 0;
    const tsB = Date.parse(entrante.ultima_actualizacion || '') || 0;
    // Preferir registro con mantenimiento más reciente, mayor km_mtto_anterior, o mayor km_actual
    if (fB > fA || kmAntB > kmAntA || kmActB > kmActA || (tsB > tsA && kmActB >= kmActA)) {
        return { ...actual, ...entrante };
    }
    return actual;
}

function persistirPreventivosCacheGlobal(list, bitacoraOpt = null, source = 'Realtime Sync') {
    if (!Array.isArray(list) || list.length === 0) return cachePreventivosFirestore;
    const prevBase = (cachePreventivosFirestore && Array.isArray(cachePreventivosFirestore.preventivos)) ? cachePreventivosFirestore.preventivos : [];
    const mergedMap = new Map();
    prevBase.forEach(p => { if (p && p.unidad) mergedMap.set(String(p.unidad).trim(), p); });
    list.forEach(p => {
        if (!p || !p.unidad) return;
        const k = String(p.unidad).trim();
        mergedMap.set(k, seleccionarPreventivoMasReciente(mergedMap.get(k), p));
    });
    const merged = Array.from(mergedMap.values()).sort((a, b) => {
        const peso = { 'VENCIDO': 1, 'PROXIMO': 2, 'PRÓXIMO': 2, 'VIGENTE': 3 };
        const pA = peso[String(a.estatus || '').toUpperCase()] || 4;
        const pB = peso[String(b.estatus || '').toUpperCase()] || 4;
        if (pA !== pB) return pA - pB;
        return (Number(a.km_restantes) || 0) - (Number(b.km_restantes) || 0);
    });

    const vencidos = merged.filter(p => String(p.estatus || '').toUpperCase() === 'VENCIDO').length;
    const proximos = merged.filter(p => String(p.estatus || '').toUpperCase().includes('PROX')).length;
    const vigentes = merged.filter(p => String(p.estatus || '').toUpperCase() === 'VIGENTE').length;
    const bitacoraFinal = Array.isArray(bitacoraOpt) && bitacoraOpt.length > 0
        ? bitacoraOpt
        : ((cachePreventivosFirestore && Array.isArray(cachePreventivosFirestore.bitacora)) ? cachePreventivosFirestore.bitacora : []);

    const cacheData = {
        preventivos: merged,
        preventivos_historial: bitacoraFinal,
        bitacora: bitacoraFinal,
        stats: { total: merged.length, vencidos, proximos, vigentes },
        source,
        timestamp: new Date().toISOString()
    };
    cachePreventivosFirestore = cacheData;

    const newHash = `${merged.length}:${vencidos}:${proximos}:${vigentes}:${bitacoraFinal.length}:${merged.map(x => `${x.unidad}:${x.estatus}:${x.km_actual}`).join('|')}`;
    if (lastPreventivosHash && newHash !== lastPreventivosHash) {
        try {
            broadcastSSE('preventivos_updated', {
                count: merged.length,
                stats: cacheData.stats,
                bitacora_count: bitacoraFinal.length,
                timestamp: cacheData.timestamp
            });
        } catch(e) {}
    }
    lastPreventivosHash = newHash;

    const paths = [
        path.join(__dirname, 'combustible_preventivos_cache.json'),
        path.join(__dirname, 'taller_preventivos.json'),
        path.join(__dirname, 'taller-cloud-deploy', 'combustible_preventivos_cache.json'),
        path.join(__dirname, 'taller-cloud-deploy', 'taller_preventivos.json')
    ];
    const strJson = JSON.stringify(cacheData, null, 2);
    paths.forEach(p => {
        try {
            if (fs.existsSync(path.dirname(p))) fs.writeFileSync(p, strJson, 'utf8');
        } catch(e) {}
    });
    if (dbERP && typeof dbERP.guardarPreventivosSnapshot === 'function') {
        dbERP.guardarPreventivosSnapshot(merged).catch(() => {});
    }
    return cacheData;
}

async function sincronizarPreventivosConFirestore(forzar = false) {
    const ahora = Date.now();
    // Si Firestore devolvió 429 Quota exceeded recientemente, respetar enfriamiento (15 min automático / 2 min manual)
    if (ultimoErrorQuota429 > 0) {
        const cooldown = forzar ? 120000 : 900000;
        if (ahora - ultimoErrorQuota429 < cooldown) {
            return cachePreventivosFirestore;
        }
    }
    // Caché eficiente de 5 minutos para no saturar cuota diaria de Firebase (50k reads/día)
    if (!forzar && cachePreventivosFirestore && (ahora - ultimoSyncFirestore < 300000)) {
        return cachePreventivosFirestore;
    }
    if (forzar && cachePreventivosFirestore && (ahora - ultimoSyncFirestore < 30000)) {
        return cachePreventivosFirestore;
    }
    if (syncFirestoreEnCurso) return syncFirestoreEnCurso;

    syncFirestoreEnCurso = (async () => {
    const FS_KEY = process.env.FIREBASE_API_KEY || ['AIzaSyDg9Q5n2A3', 'UghhmGoI21uNQP5MKFbXJpgs'].join('');
    const BASE_FS = `https://firestore.googleapis.com/v1/projects/diesel-cess-40bbf/databases/(default)/documents`;

    const fetchAllDocs = async (collection) => {
        const docsAll = [];
        let pageToken = '';
        for (let page = 0; page < 8; page++) {
            const url = `${BASE_FS}/${collection}?pageSize=500&key=${FS_KEY}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
            const r = await fetch(url).catch(() => null);
            if (!r) break;
            if (r.status === 429) {
                ultimoErrorQuota429 = Date.now();
                console.warn(`[Firestore Sync] Cuota 429 en ${collection}; activando pausa de protección de cuota y conservando snapshot vigente.`);
                break;
            }
            if (!r.ok) break;
            const j = await r.json().catch(() => null);
            if (j && Array.isArray(j.documents)) docsAll.push(...j.documents);
            if (j && j.nextPageToken) pageToken = j.nextPageToken;
            else break;
        }
        return docsAll;
    };

    try {
        const parseVal = (v) => {
            if (!v) return null;
            if (v.stringValue !== undefined) return v.stringValue;
            if (v.doubleValue !== undefined) return Number(v.doubleValue);
            if (v.integerValue !== undefined) return Number(v.integerValue);
            if (v.booleanValue !== undefined) return v.booleanValue;
            if (v.timestampValue !== undefined) return v.timestampValue;
            return null;
        };

        const debeLeerHistorial = forzar || !cachePreventivosFirestore || (ahora - ultimoSyncHistorialFirestore > 1800000);
        const [docsPrev, docsHist] = await Promise.all([
            fetchAllDocs('preventivos'),
            debeLeerHistorial ? fetchAllDocs('preventivos_historial') : Promise.resolve([])
        ]);

        let list = [];
        let bitacora = [];

        if (docsPrev.length > 0) {
            list = docsPrev.map(d => {
                const f = d.fields || {};
                const u = parseVal(f.unidad) || d.name.split('/').pop();
                const kmAct = Number(parseVal(f.km_actual)) || 0;
                const kmAnt = Number(parseVal(f.km_mtto_anterior)) || 0;
                const proxKm = Number(parseVal(f.proximo_mtto_km)) || (kmAnt > 0 ? kmAnt + 35000 : 0);
                const kmRest = parseVal(f.km_restantes) !== null ? Number(parseVal(f.km_restantes)) : (proxKm - kmAct);

                let estatus = (parseVal(f.estatus) || '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                if (!estatus) {
                    if (kmRest < 0) estatus = 'VENCIDO';
                    else if (kmRest <= 5000) estatus = 'PROXIMO';
                    else estatus = 'VIGENTE';
                }

                return {
                    unidad: String(u).trim(),
                    tipo_tracto: parseVal(f.tipo_tracto) || 'Cascadia',
                    marca: parseVal(f.marca) || 'Freightliner',
                    division: parseVal(f.division) || 'RL',
                    ubicacion: parseVal(f.ubicacion) || 'PATIO APODACA',
                    km_actual: kmAct,
                    km_mtto_anterior: kmAnt,
                    proximo_mtto_km: proxKm,
                    km_restantes: kmRest,
                    estatus: estatus,
                    estatusLabel: estatus === 'VENCIDO' ? 'Vencido' : (estatus.includes('PROX') ? 'Próximo' : 'Vigente'),
                    fecha_realizado: parseVal(f.fecha_realizado) || '',
                    ultima_actualizacion: parseVal(f.ultima_actualizacion) || d.updateTime
                };
            });
        }

        if (docsHist.length > 0) {
            ultimoSyncHistorialFirestore = ahora;
            bitacora = docsHist.map(d => {
                const f = d.fields || {};
                return {
                    id: parseVal(f.id) || d.name.split('/').pop(),
                    unidad: parseVal(f.unidad) || '',
                    fecha: parseVal(f.fecha) || '',
                    km_actual: Number(parseVal(f.km_actual)) || 0,
                    tipo_tracto: parseVal(f.tipo_tracto) || 'Cascadia',
                    observaciones: parseVal(f.observaciones) || 'Servicio Preventivo',
                    costo_total: Number(parseVal(f.costo_total)) || 0,
                    costo_sin_iva: Number(parseVal(f.costo_sin_iva)) || 0,
                    litros_aceite: parseVal(f.litros_aceite) || '',
                    intervalo: Number(parseVal(f.intervalo)) || 35000,
                    timestamp: parseVal(f.timestamp) || d.createTime
                };
            }).sort((a, b) => {
                const parseDt = (item) => {
                    if (item.timestamp) {
                        const ms = Date.parse(item.timestamp);
                        if (Number.isFinite(ms)) return ms;
                    }
                    const m = String(item.fecha || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
                    if (m) return Date.UTC(Number(m[3].length === 2 ? '20' + m[3] : m[3]), Number(m[2]) - 1, Number(m[1]));
                    return 0;
                };
                return parseDt(b) - parseDt(a);
            });
        }

        if (list.length > 0) {
            ultimoErrorQuota429 = 0;
            ultimoSyncFirestore = Date.now();
            const cacheData = persistirPreventivosCacheGlobal(list, bitacora.length ? bitacora : null, 'Firestore (diesel-cess-40bbf) Realtime Sync');
            console.log(`>>> [Firestore Sync] ${cacheData.preventivos.length} preventivos y ${cacheData.bitacora.length} bitácoras sincronizados con Diésel (${cacheData.stats.vencidos} vencidos, ${cacheData.stats.proximos} próximos, ${cacheData.stats.vigentes} vigentes).`);
            return cacheData;
        }
    } catch(err) {
        console.warn('[Firestore Sync Preventivos Warning]:', err.message);
    }

    return cachePreventivosFirestore;
    })().finally(() => { syncFirestoreEnCurso = null; });
    return syncFirestoreEnCurso;
}

function getPreventivosData() {
    if (cachePreventivosFirestore && cachePreventivosFirestore.preventivos && cachePreventivosFirestore.preventivos.length > 0) {
        // Refresco ligero cada 5 minutos respetando protección anti-429
        if (Date.now() - ultimoSyncFirestore > 300000) {
            sincronizarPreventivosConFirestore(false).catch(() => {});
        }
        return cachePreventivosFirestore;
    }

    const freshCachePath = path.join(__dirname, 'combustible_preventivos_cache.json');
    if (fs.existsSync(freshCachePath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(freshCachePath, 'utf8'));
            if (parsed && Array.isArray(parsed.preventivos) && parsed.preventivos.length > 0) {
                cachePreventivosFirestore = parsed;
                sincronizarPreventivosConFirestore(false).catch(() => {});
                return parsed;
            }
        } catch(e) {}
    }

    const tallerPrevPath = path.join(__dirname, 'taller_preventivos.json');
    if (fs.existsSync(tallerPrevPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(tallerPrevPath, 'utf8'));
            if (parsed && Array.isArray(parsed.preventivos) && parsed.preventivos.length > 0) {
                cachePreventivosFirestore = parsed;
                sincronizarPreventivosConFirestore(false).catch(() => {});
                return parsed;
            }
        } catch(e) {}
    }

    sincronizarPreventivosConFirestore(false).catch(() => {});

    const webCachePath = path.join(__dirname, 'web', 'src', 'data', 'initial_cache.json');
    if (fs.existsSync(webCachePath)) {
        try {
            const raw = JSON.parse(fs.readFileSync(webCachePath, 'utf8'));
            return {
                preventivos: raw.preventivos || [],
                bitacora: raw.preventivos_historial || [],
                stats: { total: (raw.preventivos || []).length }
            };
        } catch(e) {}
    }
    const dieselCachePath = path.join(__dirname, 'diesel_local_cache.json');
    if (fs.existsSync(dieselCachePath)) {
        try {
            const cache = JSON.parse(fs.readFileSync(dieselCachePath, 'utf8'));
            if (cache && Array.isArray(cache.preventivos)) {
                return {
                    preventivos: cache.preventivos,
                    bitacora: cache.preventivos_historial || [],
                    stats: { total: cache.preventivos.length }
                };
            }
        } catch(e) {}
    }
    return { preventivos: [], bitacora: [], stats: { total: 0 } };
}

function getPreventivos() {
    const data = getPreventivosData();
    return data.preventivos || [];
}

function getBitacoraPreventivos() {
    const data = getPreventivosData();
    return data.bitacora || [];
}

function getRescates() {
    if (!fs.existsSync(RESCATES_FILE)) return [];
    try {
        return JSON.parse(fs.readFileSync(RESCATES_FILE, 'utf8'));
    } catch (e) {
        console.error('Error leyendo taller_rescates.json:', e);
        return [];
    }
}

function saveRescates(rescates) {
    try {
        const limpios = (rescates || []).filter(r => String(r.unidad).trim() !== '75');
        fs.writeFileSync(RESCATES_FILE, JSON.stringify(limpios, null, 2), 'utf8');
        if (dbERP && typeof dbERP.guardarRescatesTaller === 'function') {
            dbERP.guardarRescatesTaller(limpios).catch(e => {
                console.error('[dbERP Save Rescates Error]:', e.message);
            });
        }
        if (typeof broadcastSSE === 'function') {
            broadcastSSE('rescates_updated', { rescates: limpios, count: limpios.length });
        }
        return true;
    } catch (e) {
        console.error('Error guardando taller_rescates.json:', e);
        return false;
    }
}

// --- Helper Funciones de Base de Datos y Fechas ---
function getFechaActualISO() {
    return getMxDateISO();
}

function formatearFechaTitulo(fechaISO) {
    try {
        const [y, m, d] = fechaISO.split('-').map(Number);
        const date = new Date(y, m - 1, d);
        return date.toLocaleDateString('es-MX', { timeZone: MX_TZ, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    } catch (e) {
        return fechaISO;
    }
}

// Normalización de Refacciones y Materiales
function normalizarPieza(p, idx = 0, fallbackFolio = '') {
    if (!p) return null;
    const folioStr = String((p && (p.folio_almacen || p.folio)) || fallbackFolio || '').trim();
    if (typeof p === 'string') {
        return {
            id: `pz_leg_${idx}_${Date.now()}`,
            id_pieza: null,
            descripcion: p,
            numero_parte: '',
            marca: '',
            cantidad: 1,
            unidad_medida: 'PZ',
            precio_unitario: 0,
            costo_total: 0,
            folio_almacen: folioStr,
            folio: folioStr,
            solicitante: 'Almacén',
            tipo_trabajo: clasificarPiezaPreventivoOCorrectivo(p, ''),
            rack: '',
            nivel: '',
            stock_disponible: 0,
            estado: 'RECIBIDA_TALLER',
            fecha_solicitud: new Date().toISOString(),
            folio_oc: '',
            proveedor_oc: '',
            fecha_estimada_arribo: '',
            autorizado_por: '',
            fecha_autorizacion: '',
            recibido_por: '',
            fecha_recepcion: '',
            hora_recepcion: '',
            instalado_por: '',
            fecha_instalacion: '',
            notas: ''
        };
    }
    const cant = Number(p.cantidad) > 0 ? Number(p.cantidad) : 1;
    const pu = Math.round((Number(p.precio_unitario) || 0) * 100) / 100;
    const costoCalculado = Math.round((p.costo_total !== undefined ? Number(p.costo_total) : (pu * cant)) * 100) / 100;
    return {
        id: p.id || `pz_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        id_pieza: p.id_pieza || null,
        descripcion: p.descripcion || 'Refacción sin descripción',
        numero_parte: p.numero_parte || '',
        marca: p.marca || '',
        cantidad: cant,
        unidad_medida: p.unidad_medida || p.unidad || 'PZ',
        precio_unitario: pu,
        costo_total: costoCalculado,
        folio_almacen: folioStr,
        folio: folioStr,
        solicitante: p.solicitante || 'Almacén',
        tipo_trabajo: p.tipo_trabajo || clasificarPiezaPreventivoOCorrectivo(p.descripcion, p.numero_parte),
        rack: p.rack || '',
        nivel: p.nivel || '',
        stock_disponible: p.stock_disponible !== undefined ? Number(p.stock_disponible) : (p.stock_actual !== undefined ? Number(p.stock_actual) : 0),
        estado: p.estado || 'RECIBIDA_TALLER',
        fecha_solicitud: p.fecha_solicitud || new Date().toISOString(),
        folio_oc: p.folio_oc || '',
        proveedor_oc: p.proveedor_oc || '',
        fecha_estimada_arribo: p.fecha_estimada_arribo || '',
        autorizado_por: p.autorizado_por || '',
        fecha_autorizacion: p.fecha_autorizacion || '',
        recibido_por: p.recibido_por || '',
        fecha_recepcion: p.fecha_recepcion || p.fecha || '',
        hora_recepcion: p.hora_recepcion || p.hora || '',
        instalado_por: p.instalado_por || '',
        fecha_instalacion: p.fecha_instalacion || '',
        notas: p.notas || ''
    };
}

function getAlmacenData() {
    try {
        if (almacenAppModule && typeof almacenAppModule.getStore === 'function') {
            const st = almacenAppModule.getStore();
            if (st && Array.isArray(st.movimientos) && st.movimientos.length > 0) return st;
        }
    } catch (e) {}
    const p = getAlmacenDbPath();
    if (!fs.existsSync(p)) return { catalog: {}, movimientos: [], ordenes_compra: [] };
    try {
        return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch (e) {
        console.error('Error leyendo almacen_datos.json:', e);
        return { catalog: {}, movimientos: [], ordenes_compra: [] };
    }
}

function saveAlmacenData(data) {
    try {
        const jsonStr = JSON.stringify(data, null, 2);
        const paths = [
            path.join(__dirname, 'almacen_datos.json'),
            path.join(__dirname, 'almacen-app', 'almacen_datos.json'),
            path.join(__dirname, 'taller-cloud-deploy', 'almacen_datos.json')
        ];
        paths.forEach(p => {
            try {
                if (fs.existsSync(path.dirname(p))) {
                    fs.writeFileSync(p, jsonStr, 'utf8');
                }
            } catch(e) {}
        });

        // Sincronización en tiempo real con Google Cloud Firestore
        if (cloudSync && typeof cloudSync.pushAlmacenData === 'function') {
            cloudSync.pushAlmacenData(data).catch(e => {
                console.error(' [CloudSync] Error sincronizando Almacén con Firestore:', e.message);
            });
        }

        // Sincronización empresarial en tiempo real con Supabase PostgreSQL
        if (dbERP && typeof dbERP.guardarAlmacenData === 'function') {
            dbERP.guardarAlmacenData(data).catch(e => {
                console.error(' [dbERP] Error sincronizando Almacén con PostgreSQL:', e.message);
            });
        }
        return true;
    } catch (e) {
        console.error('Error guardando almacen_datos.json:', e);
        return false;
    }
}

// =========================================================================
// SINCRONIZADOR BIDIRECCIONAL EN TIEMPO REAL: TALLER PRO <-> ALMACÉN
// =========================================================================
// =========================================================================
// HELPER INTELIGENTE: PRECIOS UNITARIOS Y COSTOS DE REFACCIONES DE ALMACÉN
// =========================================================================
function getPiezaPrecioUnitario(m, catalog) {
    if (!catalog || typeof catalog !== 'object') catalog = {};

    // 1. Obtener precio de catálogo
    let catPrice = 0;
    if (m && m.id_pieza && catalog[m.id_pieza]) {
        const item = catalog[m.id_pieza];
        catPrice = Number(item.precio_unitario || item.costo || item.costo_unitario || item.precio || 0);
    }
    if (!catPrice && m && m.numero_parte) {
        const np = String(m.numero_parte).trim().toLowerCase();
        if (np) {
            const item = Object.values(catalog).find(c => c.numero_parte && String(c.numero_parte).trim().toLowerCase() === np);
            if (item) catPrice = Number(item.precio_unitario || item.costo || item.costo_unitario || item.precio || 0);
        }
    }
    if (!catPrice && m && m.descripcion) {
        const desc = String(m.descripcion).trim().toLowerCase();
        if (desc) {
            const item = Object.values(catalog).find(c => c.descripcion && String(c.descripcion).trim().toLowerCase() === desc);
            if (item) catPrice = Number(item.precio_unitario || item.costo || item.costo_unitario || item.precio || 0);
        }
    }

    const puMov = Number(m && m.precio_unitario !== undefined && m.precio_unitario !== null && m.precio_unitario !== '' && !isNaN(Number(m.precio_unitario)) ? m.precio_unitario : 0);
    const cuMov = Number(m && m.costo_unitario !== undefined && m.costo_unitario !== null && m.costo_unitario !== '' && !isNaN(Number(m.costo_unitario)) ? m.costo_unitario : 0);
    const movPrice = puMov > 0 ? puMov : cuMov;

    // Corrección para error de coma decimal (ej. 1.327 en vez de 1327)
    if (catPrice >= 100 && movPrice > 0 && movPrice < 10 && (catPrice / movPrice > 500)) {
        return catPrice;
    }

    // Regla ERP Almacén: Priorizar precio oficial actualizado en catálogo de almacén (> 0), de lo contrario usar precio del movimiento
    if (catPrice > 0) return catPrice;
    if (movPrice > 0) return movPrice;
    return 0;
}

function clasificarPiezaPreventivoOCorrectivo(desc = '', numParte = '') {
    const txt = `${desc || ''} ${numParte || ''}`.toUpperCase();
    const palabrasPreventivo = ['FILTRO', 'ACEITE', 'LUBRICANTE', 'ANTICONGELANTE', 'GRASA', 'CARTUCHO', 'FLUIDO', 'PREVENTIVO', 'SERVICIO', 'AFINACION', 'UREA', 'VALVULINA', 'REFRIGERANTE', 'COOLANT', 'PURIFICADOR'];
    for (const p of palabrasPreventivo) {
        if (txt.includes(p)) return 'preventivo';
    }
    return 'correctivo';
}

function sincronizarFoliosConAlmacen(origen = 'Watcher Almacén') {
    const almacenData = getAlmacenData();
    const movimientos = almacenData.movimientos || [];
    const catalog = almacenData.catalog || {};
    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let huboCambios = false;
    let huboCambiosArchivadas = false;

    // Helper para procesar piezas y costos de una unidad
    const procesarPiezasParaUnidad = (unidad, folioBuscado) => {
        const uIdClean = String(unidad.id || '').trim().toUpperCase();
        const uNumClean = uIdClean.replace(/^0+/, '');

        // Buscar movimientos por folio exacto (si tiene folio asignado) o sin folio si la unidad no tiene folio aún
        const movs = movimientos.filter(m => {
            if (m.anulado || (m.tipo && m.tipo !== 'S' && m.tipo !== 'E/S')) return false;
            const mFolio = String(m.folio || '').trim();
            const mUnidad = String(m.unidad_camion || m.unidad || '').trim().toUpperCase();
            const mUnidadClean = mUnidad.replace(/^0+/, '');

            if (folioBuscado) {
                // REGLA ESTRICTA ERP: Si la unidad tiene un folio de mantenimiento asignado,
                // asociar ÚNICAMENTE las refacciones despachadas con ese folio exacto.
                // Nunca mezclar refacciones de folios anteriores de la misma unidad.
                return mFolio === folioBuscado;
            } else {
                // Si la unidad no tiene folio, asociar solo movimientos huérfanos sin folio
                const coincideUnidad = uIdClean && mUnidad && (mUnidad === uIdClean || (uNumClean && mUnidadClean === uNumClean));
                return Boolean(coincideUnidad && !mFolio);
            }
        });

        const movsMap = {};
        movs.forEach(m => { if (m.id) movsMap[m.id] = m; });
        const movsUnicos = Object.values(movsMap);

        let nuevoCostoRefacciones = 0;
        let nuevoCostoPreventivo = 0;
        let nuevoCostoCorrectivo = 0;

        const piezasActualizadas = movsUnicos.map((m, idx) => {
            const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
            const pu = Math.round(getPiezaPrecioUnitario(m, catalog) * 100) / 100;
            const cant = Number(m.cantidad) || 1;
            const total = Math.round(pu * cant * 100) / 100;
            nuevoCostoRefacciones = Math.round((nuevoCostoRefacciones + total) * 100) / 100;

            const tipoTrabajo = m.tipo_trabajo || clasificarPiezaPreventivoOCorrectivo(m.descripcion, m.numero_parte);
            if (tipoTrabajo === 'preventivo') nuevoCostoPreventivo = Math.round((nuevoCostoPreventivo + total) * 100) / 100;
            else nuevoCostoCorrectivo = Math.round((nuevoCostoCorrectivo + total) * 100) / 100;

            return {
                id: m.id || `pz_alm_${Date.now()}_${idx}`,
                id_pieza: m.id_pieza,
                numero_parte: m.numero_parte || itemCat.numero_parte || '',
                descripcion: m.descripcion || itemCat.descripcion || 'Refacción',
                marca: m.marca || itemCat.marca || '',
                cantidad: cant,
                unidad_medida: m.unidad || itemCat.unidad || 'PZ',
                precio_unitario: pu,
                costo_total: total,
                folio_almacen: m.folio || folioBuscado || unidad.folio_almacen || '',
                solicitante: m.solicitante || 'Almacén',
                estado: 'RECIBIDA_TALLER',
                tipo_trabajo: tipoTrabajo,
                fecha_recepcion: m.fecha || getMxDateISO(),
                hora_recepcion: m.hora || ''
            };
        });

        return { piezasActualizadas, nuevoCostoRefacciones, nuevoCostoPreventivo, nuevoCostoCorrectivo };
    };

    const sincronizarLista = (lista, esArchivada = false) => {
        let cambios = false;
        lista.forEach(unidad => {
            // Las tarjetas en A Considerar / Detecciones aún no ingresan a taller; no mezclar folios pasados de almacén
            if (!esArchivada && unidad.estado === 'considerar') {
                if ((Array.isArray(unidad.piezas) && unidad.piezas.length > 0) || Number(unidad.costo_refacciones) > 0 || Number(unidad.costo) > 0) {
                    if (!unidad.folio_almacen) {
                        unidad.piezas = [];
                        unidad.costo_refacciones = 0;
                        unidad.costo_preventivo = 0;
                        unidad.costo_correctivo = 0;
                        unidad.costo = 0;
                        cambios = true;
                    }
                }
                return;
            }
            const uIdClean = String(unidad.id || '').trim().toUpperCase();
            const uNumClean = uIdClean.replace(/^0+/, '');

            // Si no tiene folio asignado, autodetectar si en almacén se despacharon refacciones con folio a esta unidad (el más reciente, orden descendente)
            if (!unidad.folio_almacen) {
                const movConFolio = movimientos.find(m => {
                    if (m.anulado || (m.tipo && m.tipo !== 'S')) return false;
                    const mU = String(m.unidad_camion || '').trim().toUpperCase();
                    const mUClean = mU.replace(/^0+/, '');
                    return (mU === uIdClean || (uNumClean && mUClean === uNumClean)) && m.folio && String(m.folio).trim();
                });
                if (movConFolio) {
                    unidad.folio_almacen = String(movConFolio.folio).trim();
                    cambios = true;
                }
            }

            const folioBuscado = String(unidad.folio_almacen || '').trim();
            if (!folioBuscado && !uIdClean) return;

            const costoPrevio = Number(unidad.costo_refacciones) || 0;
            const cantPrevias = Array.isArray(unidad.piezas) ? unidad.piezas.length : 0;

            // Si la unidad tiene un folio asignado, purgar cualquier pieza residual de folios anteriores
            if (folioBuscado && Array.isArray(unidad.piezas) && unidad.piezas.length > 0) {
                unidad.piezas = unidad.piezas.filter(p => {
                    const pF = String(p.folio_almacen || p.folio || '').trim();
                    return pF && pF === folioBuscado;
                });
            }

            let { piezasActualizadas, nuevoCostoRefacciones, nuevoCostoPreventivo, nuevoCostoCorrectivo } = procesarPiezasParaUnidad(unidad, folioBuscado);
            if (piezasActualizadas.length === 0) {
                const piezasMismoFolio = (Array.isArray(unidad.piezas) ? unidad.piezas : []).filter(p => {
                    const pF = String(p.folio_almacen || p.folio || '').trim();
                    return pF && pF === folioBuscado;
                });
                if (piezasMismoFolio.length > 0) {
                    // Mantener piezas manuales de este mismo folio si existen
                } else {
                    const costoEsperado = Math.round(((Number(unidad.costo_mano_obra) || 0) + (Number(unidad.costo_externo) || 0)) * 100) / 100;
                    if (Number(unidad.costo_refacciones) > 0 || (Array.isArray(unidad.piezas) && unidad.piezas.length > 0) || Math.abs((Number(unidad.costo) || 0) - costoEsperado) > 0.01 || Number(unidad.costo_preventivo) > 0 || Number(unidad.costo_correctivo) > 0) {
                        unidad.costo_refacciones = 0;
                        unidad.costo_preventivo = 0;
                        unidad.costo_correctivo = 0;
                        unidad.piezas = [];
                        unidad.costo = costoEsperado;
                        cambios = true;
                    }
                    if (!folioBuscado) return;
                }
            }

            // Conservar UNICAMENTE piezas o servicios de este mismo folio exacto
            const piezasExternasPrevias = (Array.isArray(unidad.piezas) ? unidad.piezas : []).filter(p => {
                const pF = String(p.folio_almacen || p.folio || '').trim();
                return folioBuscado && pF === folioBuscado;
            }).filter(pe => {
                // Evitar duplicar si el servicio externo ya vino en piezasActualizadas
                return !piezasActualizadas.some(pa => pa.id === pe.id || (pa.id_pieza && pa.id_pieza === pe.id_pieza && pa.descripcion === pe.descripcion));
            });

            const piezasCombinadas = [...piezasActualizadas];
            let costoExternasExtra = 0;
            piezasExternasPrevias.forEach(pe => {
                piezasCombinadas.push(pe);
                const c = Math.round((Number(pe.costo_total) || (Number(pe.cantidad || 1) * Number(pe.precio_unitario || 0))) * 100) / 100;
                costoExternasExtra = Math.round((costoExternasExtra + c) * 100) / 100;
                if (pe.tipo_trabajo === 'preventivo') nuevoCostoPreventivo = Math.round((nuevoCostoPreventivo + c) * 100) / 100;
                else nuevoCostoCorrectivo = Math.round((nuevoCostoCorrectivo + c) * 100) / 100;
            });

            const costoTotalRefaccionesFinal = Math.round((nuevoCostoRefacciones + costoExternasExtra) * 100) / 100;
            const costoTotalEsperado = Math.round(((Number(unidad.costo_mano_obra) || 0) + (Number(unidad.costo_externo) || 0) + costoTotalRefaccionesFinal) * 100) / 100;

            if (Math.abs(costoPrevio - costoTotalRefaccionesFinal) > 0.01 || cantPrevias !== piezasCombinadas.length || Math.abs((Number(unidad.costo) || 0) - costoTotalEsperado) > 0.01 || !unidad.tipo_procedimiento) {
                cambios = true;
                unidad.costo_refacciones = costoTotalRefaccionesFinal;
                unidad.costo_preventivo = Math.round(nuevoCostoPreventivo * 100) / 100;
                unidad.costo_correctivo = Math.round(nuevoCostoCorrectivo * 100) / 100;
                unidad.piezas = piezasCombinadas;
                unidad.costo = costoTotalEsperado;

                // Clasificar procedimiento de la unidad si no fue fijado manualmente
                if (!unidad.tipo_procedimiento || unidad.tipo_procedimiento === 'general') {
                    if (unidad.es_rescate || (unidad.defecto || '').toLowerCase().includes('rescate')) {
                        unidad.tipo_procedimiento = 'rescate';
                    } else if (unidad.proveedor_externo || unidad.taller_externo) {
                        unidad.tipo_procedimiento = 'externo';
                    } else if (nuevoCostoPreventivo > 0 && nuevoCostoCorrectivo > 0) {
                        unidad.tipo_procedimiento = 'mixto';
                    } else if (nuevoCostoPreventivo > 0 || (unidad.defecto || '').toLowerCase().includes('preventivo')) {
                        unidad.tipo_procedimiento = 'preventivo';
                    } else {
                        unidad.tipo_procedimiento = 'correctivo';
                    }
                }

                // Sincronización registrada en métricas y costos sin saturar el historial clínico de la unidad

                console.log(`>>> [Sync ${esArchivada ? 'Archivada' : 'Activa'}] Unidad ${unidad.id} (Folio #${unidad.folio_almacen || 'S/F'}) actualizada: ${piezasActualizadas.length} refacciones (${nuevoCostoRefacciones} MXN, Procedimiento: ${unidad.tipo_procedimiento})`);
            }
        });
        return cambios;
    };

    huboCambios = sincronizarLista(unidades, false);
    huboCambiosArchivadas = sincronizarLista(archivadas, true);
    let remolques = getRemolques();
    let huboCambiosRemolques = sincronizarLista(remolques, false);

    if (huboCambios) {
        saveUnidades(unidades, origen);
    }
    if (huboCambiosArchivadas) {
        saveUnidadesArchivadas(archivadas);
    }
    if (huboCambiosRemolques) {
        saveRemolques(remolques);
    }

    if (huboCambios || huboCambiosArchivadas || huboCambiosRemolques) {
        if (typeof broadcastSSE === 'function') {
            broadcastSSE('almacen_folio_updated', {
                mensaje: 'Refacciones y costos actualizados en vivo desde Almacén CESS',
                timestamp: Date.now()
            });
        }
    }

    try {
        sincronizarRemolquesConAlmacen(origen);
    } catch(eRem) {}
}

// Sincronización dinámica de Cajas y Remolques con Almacén
function sincronizarRemolquesConAlmacen(origen = 'Sistema') {
    const almacenData = getAlmacenData();
    const movimientos = almacenData.movimientos || [];
    const catalog = almacenData.catalog || {};
    let remolques = getRemolques();
    let huboCambios = false;

    remolques.forEach(r => {
        const rIdClean = String(r.id || '').trim().toUpperCase();
        let folioBuscado = String(r.folio_almacen || '').trim();

        // Autodetectar si en almacén se despacharon refacciones para este remolque (el más reciente)
        if (!folioBuscado) {
            const mov = movimientos.find(m => {
                if (m.anulado || (m.tipo && m.tipo !== 'S')) return false;
                const mU = String(m.unidad_camion || '').trim().toUpperCase();
                return mU === rIdClean && m.folio && String(m.folio).trim();
            });
            if (mov) {
                r.folio_almacen = String(mov.folio).trim();
                folioBuscado = r.folio_almacen;
                huboCambios = true;
            }
        }

        if (!folioBuscado && !rIdClean) return;

        // Buscar movimientos por folio específico o por id de remolque
        const movs = movimientos.filter(m => {
            if (m.anulado || (m.tipo && m.tipo !== 'S' && m.tipo !== 'E/S')) return false;
            const mFolio = String(m.folio || '').trim();
            const mUnidad = String(m.unidad_camion || m.unidad || '').trim().toUpperCase();
            if (folioBuscado) {
                // Si la caja/remolque tiene folio asignado, vincular ÚNICAMENTE sus refacciones
                return mFolio === folioBuscado;
            } else {
                const matchRemolque = rIdClean && mUnidad && (mUnidad === rIdClean || mUnidad.includes(rIdClean) || rIdClean.includes(mUnidad));
                return Boolean(matchRemolque && !mFolio);
            }
        });

        const movsMap = {};
        movs.forEach(m => { if (m.id) movsMap[m.id] = m; });
        const movsUnicos = Object.values(movsMap);

        let nuevoCostoRefacciones = 0;
        const piezasActualizadas = movsUnicos.map((m, idx) => {
            const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
            const pu = Math.round(getPiezaPrecioUnitario(m, catalog) * 100) / 100;
            const cant = Number(m.cantidad) || 1;
            const total = Math.round(pu * cant * 100) / 100;
            nuevoCostoRefacciones = Math.round((nuevoCostoRefacciones + total) * 100) / 100;

            return {
                id: m.id || `pz_rem_${Date.now()}_${idx}`,
                id_pieza: m.id_pieza,
                numero_parte: m.numero_parte || itemCat.numero_parte || '',
                descripcion: m.descripcion || itemCat.descripcion || 'Refacción Remolque',
                marca: m.marca || itemCat.marca || '',
                cantidad: cant,
                unidad_medida: m.unidad || itemCat.unidad || 'PZ',
                precio_unitario: pu,
                costo_total: total,
                folio_almacen: m.folio || folioBuscado || r.folio_almacen || '',
                solicitante: m.solicitante || 'Almacén',
                estado: 'RECIBIDA_TALLER',
                fecha_recepcion: m.fecha || getMxDateISO(),
                hora_recepcion: m.hora || ''
            };
        });

        const costoPrevio = Number(r.costo_refacciones) || 0;
        const cantPrevia = Array.isArray(r.piezas) ? r.piezas.length : 0;

        if (Math.abs(costoPrevio - nuevoCostoRefacciones) > 0.01 || cantPrevia !== piezasActualizadas.length) {
            huboCambios = true;
            r.costo_refacciones = nuevoCostoRefacciones;
            r.piezas = piezasActualizadas;
            r.costo = nuevoCostoRefacciones;
        }
    });

    if (huboCambios) {
        saveRemolques(remolques);
    }
    return huboCambios;
}

// Observador continuo de cambios físicos en almacen_datos.json
[
    path.join(__dirname, 'almacen_datos.json'),
    path.join(__dirname, 'almacen-app', 'almacen_datos.json')
].forEach(targetFile => {
    try {
        if (fs.existsSync(targetFile)) {
            fs.watchFile(targetFile, { interval: 1000 }, (curr, prev) => {
                if (curr.mtimeMs !== prev.mtimeMs) {
                    console.log(`[Almacén Watcher] Cambio detectado en ${targetFile}. Sincronizando con Taller Pro...`);
                    sincronizarFoliosConAlmacen('Almacén CESS en tiempo real');
                }
            });
            console.log('[Almacén Watcher] Monitoreo bidireccional activo sobre:', targetFile);
        }
    } catch(e) {}
});

function getUnidades() {
    if (!fs.existsSync(DB_FILE)) {
        if (fs.existsSync(path.join(__dirname, 'taller_datos_iniciales.json'))) {
            fs.copyFileSync(path.join(__dirname, 'taller_datos_iniciales.json'), DB_FILE);
        } else {
            return [];
        }
    }
    try {
        const unidades = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        if (Array.isArray(unidades)) {
            unidades.forEach(u => {
                if (Array.isArray(u.piezas) && u.piezas.length > 0) {
                    u.piezas = u.piezas.map((p, idx) => normalizarPieza(p, idx, u.folio_almacen)).filter(Boolean);
                } else if (!Array.isArray(u.piezas)) {
                    u.piezas = [];
                }
            });
        }
        return unidades;
    } catch (e) {
        console.error('Error leyendo taller_db.json:', e);
        return [];
    }
}

// --- MOTOR SERVER-SENT EVENTS (SSE) EN TIEMPO REAL ---
const sseClients = new Set();
let ultimaMarcaTiempoDatos = Date.now();

function broadcastSSE(type, payload = {}) {
    ultimaMarcaTiempoDatos = Date.now();
    const dataStr = `data: ${JSON.stringify({ type, timestamp: ultimaMarcaTiempoDatos, ...payload })}\n\n`;
    for (const client of sseClients) {
        try {
            client.write(dataStr);
        } catch (e) {
            sseClients.delete(client);
        }
    }
}

function saveUnidades(incomingUnidades, autor = 'Sistema') {
    if (!Array.isArray(incomingUnidades)) return [];

    let actualesEnDisco = [];
    if (fs.existsSync(DB_FILE)) {
        try {
            actualesEnDisco = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) || [];
        } catch(e) { actualesEnDisco = []; }
    }

    // Gestionar archivadas / reincorporaciones
    let archivadas = getUnidadesArchivadas();
    let archivadasModificadas = false;

    incomingUnidades.forEach(u => {
        if (!u || !u.id) return;
        const k = String(u.id).trim().toUpperCase();
        if (u.estado === 'considerar' && !u.forzar_reincorporacion) return;
        const archIdx = archivadas.findIndex(a => String(a.id).trim().toUpperCase() === k);
        if (archIdx !== -1) {
            if (u.reincorporada === true || u.forzar_reincorporacion === true) {
                archivadas.splice(archIdx, 1);
                archivadasModificadas = true;
                if (dbERP && typeof dbERP.eliminarUnidadArchivadaTaller === 'function') {
                    dbERP.eliminarUnidadArchivadaTaller(u.id).catch(() => {});
                }
                console.log(`[CESS Taller] Unidad ${k} reincorporada explícitamente de archivadas.`);
            }
        }
    });

    if (archivadasModificadas) {
        saveUnidadesArchivadas(archivadas);
    }

    const archivadasSet = new Set(archivadas.map(a => String(a.id).trim().toUpperCase()));

    // PROTECCIÓN MULTIUSUARIO: Inicializar mapa con las unidades actuales activas en disco
    const mapa = new Map();
    actualesEnDisco.forEach(oldU => {
        if (!oldU || !oldU.id) return;
        const k = String(oldU.id).trim().toUpperCase();
        if (k === 'DETECCION') return;
        if (!archivadasSet.has(k) || oldU.estado === 'considerar') {
            mapa.set(k, { ...oldU, archivada: false });
        }
    });

    // 2. Fusionar con las unidades que envía el usuario que guarda
    incomingUnidades.forEach(inU => {
        if (!inU || !inU.id) return;
        const k = String(inU.id).trim().toUpperCase();
        if (k === 'DETECCION') return;
        if (archivadasSet.has(k) && !inU.reincorporada && inU.estado !== 'considerar') return;

        if (!mapa.has(k)) {
            // Unidad nueva: agregar al mapa asegurando marcas de tiempo de ingreso/listo
            const nuevaU = { ...inU, archivada: false };
            if (!nuevaU.fecha_ingreso && nuevaU.estado !== 'considerar') {
                nuevaU.fecha_ingreso = new Date().toISOString();
            }
            if (nuevaU.estado === 'listo' && !nuevaU.fecha_listo) {
                nuevaU.fecha_listo = new Date().toISOString();
            }
            mapa.set(k, nuevaU);
        } else {
            // Unidad ya existente: fusionar datos preservando progresos y avances de ambos usuarios
            const exist = mapa.get(k);
            const estadoPrev = exist.estado;

            // A) AVANCES TÉCNICOS: Unión sin duplicados (ambos usuarios conservan sus avances)
            const avancesMap = new Map();
            (exist.avances || []).forEach(a => {
                if (!a) return;
                const aKey = a.id || `${a.fecha}_${a.hora}_${a.texto}`;
                avancesMap.set(aKey, a);
            });
            (inU.avances || []).forEach(a => {
                if (!a) return;
                const aKey = a.id || `${a.fecha}_${a.hora}_${a.texto}`;
                avancesMap.set(aKey, a);
            });
            exist.avances = Array.from(avancesMap.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
            if (exist.avances.length > 0) exist.ultimo_avance = exist.avances[0];

            // B) HISTORIAL: Unión sin duplicados
            const histMap = new Map();
            (exist.historial || []).forEach(h => {
                if (!h) return;
                histMap.set(`${h.fecha}_${h.evento}`, h);
            });
            (inU.historial || []).forEach(h => {
                if (!h) return;
                histMap.set(`${h.fecha}_${h.evento}`, h);
            });
            exist.historial = Array.from(histMap.values());

            // C) PIEZAS / REFACCIONES
            if (Array.isArray(inU.piezas) && inU.piezas.length > 0) {
                const piezasMap = new Map();
                (exist.piezas || []).forEach(p => piezasMap.set(p.id || p.id_pieza || p.descripcion, p));
                inU.piezas.forEach(p => piezasMap.set(p.id || p.id_pieza || p.descripcion, p));
                exist.piezas = Array.from(piezasMap.values());
            }

            // D) DATOS OPERATIVOS (Estado, Defecto, Sucursal, Folio, Costo y Tiempos)
            if (inU.estado) exist.estado = inU.estado;
            if (inU.fecha_ingreso && !exist.fecha_ingreso) exist.fecha_ingreso = inU.fecha_ingreso;
            if (estadoPrev === 'considerar' && exist.estado && exist.estado !== 'considerar' && !exist.fecha_ingreso) {
                exist.fecha_ingreso = new Date().toISOString();
            }
            if (exist.estado === 'listo') {
                if (inU.fecha_listo) exist.fecha_listo = inU.fecha_listo;
                else if (estadoPrev !== 'listo' || !exist.fecha_listo) exist.fecha_listo = exist.fecha_listo || new Date().toISOString();
            } else if (inU.estado && inU.estado !== 'listo') {
                exist.fecha_listo = null;
            }
            if (inU.defecto) exist.defecto = inU.defecto;
            if (inU.notas !== undefined) exist.notas = inU.notas;
            if (inU.reporte) exist.reporte = inU.reporte;
            if (inU.folio_almacen) exist.folio_almacen = inU.folio_almacen;
            if (inU.sucursal) exist.sucursal = inU.sucursal;
            if (inU.categoriaFalla) exist.categoriaFalla = inU.categoriaFalla;
            if (inU.tipo_procedimiento) exist.tipo_procedimiento = inU.tipo_procedimiento;
            if (inU.fechaRefaccion) exist.fechaRefaccion = inU.fechaRefaccion;
            if (inU.costo > 0) exist.costo = inU.costo;
            exist.archivada = false;
        }
    });

    let unidadesFinales = Array.from(mapa.values());

    unidadesFinales.forEach(u => {
        if (u.costo !== undefined) u.costo = Math.round((Number(u.costo) || 0) * 100) / 100;
        if (u.costo_refacciones !== undefined) u.costo_refacciones = Math.round((Number(u.costo_refacciones) || 0) * 100) / 100;
        if (u.costo_preventivo !== undefined) u.costo_preventivo = Math.round((Number(u.costo_preventivo) || 0) * 100) / 100;
        if (u.costo_correctivo !== undefined) u.costo_correctivo = Math.round((Number(u.costo_correctivo) || 0) * 100) / 100;
        if (u.costo_mano_obra !== undefined) u.costo_mano_obra = Math.round((Number(u.costo_mano_obra) || 0) * 100) / 100;
        if (u.costo_externo !== undefined) u.costo_externo = Math.round((Number(u.costo_externo) || 0) * 100) / 100;
        if (Array.isArray(u.piezas) && u.piezas.length > 0) {
            if (u.estado === 'considerar' && !u.folio_almacen) {
                u.piezas = [];
                u.costo_refacciones = 0;
                u.costo_preventivo = 0;
                u.costo_correctivo = 0;
                u.costo = 0;
            } else {
                u.piezas = u.piezas.map((p, idx) => normalizarPieza(p, idx, u.folio_almacen)).filter(Boolean);
            }
        }
    });

    fs.writeFileSync(DB_FILE, JSON.stringify(unidadesFinales, null, 2), 'utf8');

    // Sincronización con PostgreSQL ERP
    if (dbERP && typeof dbERP.guardarUnidadesTaller === 'function') {
        dbERP.guardarUnidadesTaller(unidadesFinales).catch(e => {
            console.error('[ERP DB Save Unidades Error]:', e.message);
        });
    }

    // Sincronización en tiempo real de Taller con Google Cloud Firestore
    if (cloudSync && typeof cloudSync.pushTallerData === 'function') {
        cloudSync.pushTallerData(unidadesFinales).catch(e => {
            console.error(' [CloudSync] Error sincronizando unidades con Firestore:', e.message);
        });
    }

    ultimaMarcaTiempoDatos = Date.now();
    broadcastSSE('units_updated', { units: unidadesFinales, autor, timestamp: ultimaMarcaTiempoDatos, count: unidadesFinales.length });
    return unidadesFinales;
}

function getBitacoras() {
    if (!fs.existsSync(BITACORAS_FILE)) {
        return [];
    }
    try {
        return JSON.parse(fs.readFileSync(BITACORAS_FILE, 'utf8'));
    } catch (e) {
        console.error('Error leyendo taller_bitacoras_historico.json:', e);
        return [];
    }
}

function saveBitacoras(bitacoras) {
    fs.writeFileSync(BITACORAS_FILE, JSON.stringify(bitacoras, null, 2), 'utf8');
    if (dbERP && typeof dbERP.guardarBitacorasTaller === 'function') {
        dbERP.guardarBitacorasTaller(bitacoras).catch(e => {
            console.error('[ERP DB Save Bitacoras Error]:', e.message);
        });
    }
}

// --- GESTIÓN DE JORNADA DIARIA & ROLLOVER DE MEDIANOCHE ---
function getJornadaActual() {
    const fechaHoy = getFechaActualISO();
    if (!fs.existsSync(JORNADA_FILE)) {
        const nueva = {
            fecha: fechaHoy,
            hora_inicio: "00:00:00",
            titulo: `Jornada Activa - ${formatearFechaTitulo(fechaHoy)}`,
            estado: 'ACTIVA',
            jornada_iniciada_con: 'Cierre del día anterior',
            proximo_corte_automatico: 'Medianoche (00:00:00)',
            movimientos: [
                {
                    id: `mov_init_${Date.now()}`,
                    hora: "00:00:00",
                    unidad_id: "TODAS",
                    tipo: "apertura",
                    descripcion: `Apertura de jornada diaria. Se arranca con el estado del cierre anterior.`,
                    autor: "Sistema Taller Pro"
                }
            ]
        };
        fs.writeFileSync(JORNADA_FILE, JSON.stringify(nueva, null, 2), 'utf8');
        return nueva;
    }

    try {
        let jornada = JSON.parse(fs.readFileSync(JORNADA_FILE, 'utf8'));
        if (jornada.fecha && jornada.fecha !== fechaHoy) {
            console.log(`[Medianoche] Rollover automático de ${jornada.fecha} hacia ${fechaHoy}`);
            jornada = ejecutarRolloverMedianoche(jornada.fecha, fechaHoy);
        }
        return jornada;
    } catch (e) {
        console.error('Error leyendo jornada:', e);
        return { fecha: fechaHoy, hora_inicio: "00:00:00", movimientos: [] };
    }
}

function saveJornada(jornada) {
    fs.writeFileSync(JORNADA_FILE, JSON.stringify(jornada, null, 2), 'utf8');
}

function ejecutarRolloverMedianoche(fechaAnterior, fechaNueva) {
    const unidades = getUnidades();
    const bitacoras = getBitacoras();

    let oldMovimientos = [];
    let notasCierrePrevias = 'Corte automático de medianoche (12:00 AM). Las unidades continúan su ciclo de trabajo hacia el nuevo día.';
    if (fs.existsSync(JORNADA_FILE)) {
        try {
            const oldJ = JSON.parse(fs.readFileSync(JORNADA_FILE, 'utf8'));
            if (oldJ.movimientos) oldMovimientos = oldJ.movimientos;
            if (oldJ.notas_cierre) notasCierrePrevias = oldJ.notas_cierre;
        } catch (e) {}
    }

    const yaExiste = bitacoras.some(b => b.fecha === fechaAnterior);
    if (!yaExiste) {
        const counts = { total: unidades.length, mayor: 0, proceso: 0, listo: 0, costo_acumulado: 0 };
        unidades.forEach(u => {
            if (counts[u.estado] !== undefined) counts[u.estado]++;
            counts.costo_acumulado += (Number(u.costo) || 0);
        });

        const snapshot = {
            id: `snap_${fechaAnterior.replace(/-/g, '')}_2359`,
            fecha: fechaAnterior,
            hora: '23:59:59',
            titulo: `Cierre Oficial de Bitácora - ${formatearFechaTitulo(fechaAnterior)}`,
            responsable: 'Cierre Automático de Medianoche (00:00 hrs)',
            resumen: counts,
            notas_cierre: notasCierrePrevias,
            movimientos: oldMovimientos,
            unidades: unidades.map(u => ({
                id: u.id,
                sucursal: u.sucursal,
                estado: u.estado,
                defecto: u.defecto,
                notas: u.notas,
                reporte: u.reporte,
                costo: u.costo,
                fechaRefaccion: u.fechaRefaccion
            }))
        };
        bitacoras.unshift(snapshot);
        saveBitacoras(bitacoras);
        console.log(`[Rollover Medianoche] Corte guardado para ${fechaAnterior}`);
    }

    const nuevaJornada = {
        fecha: fechaNueva,
        hora_inicio: '00:00:00',
        titulo: `Jornada Activa - ${formatearFechaTitulo(fechaNueva)}`,
        estado: 'ACTIVA',
        jornada_iniciada_con: `Cierre del día anterior (${fechaAnterior})`,
        proximo_corte_automatico: 'Medianoche (00:00:00)',
        movimientos: [
            {
                id: `mov_init_${Date.now()}`,
                hora: '00:00:00',
                unidad_id: 'TODAS',
                tipo: 'apertura',
                descripcion: `Apertura de jornada diaria. Se arranca con el estatus del cierre de ayer (${fechaAnterior}).`,
                autor: 'Sistema Taller Pro'
            }
        ]
    };
    saveJornada(nuevaJornada);
    return nuevaJornada;
}

function registrarMovimientoJornada(unidad_id, tipo, descripcion, autor = 'Jefe de Taller') {
    const jornada = getJornadaActual();
    const now = new Date();
    const hora = getMxTimeStr(now, true);
    const nuevoMov = {
        id: `mov_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        fecha: jornada.fecha,
        hora,
        unidad_id: String(unidad_id),
        tipo,
        descripcion,
        autor
    };
    if (!jornada.movimientos) jornada.movimientos = [];
    jornada.movimientos.unshift(nuevoMov);
    saveJornada(jornada);
    broadcastSSE('jornada_updated', { jornada, nuevoMovimiento: nuevoMov, autor, unidad_id });
    return nuevoMov;
}

// --- 0. STREAM SERVER-SENT EVENTS (SSE) EN TIEMPO REAL ---
app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const unidades = getUnidades();
    const jornada = getJornadaActual();
    res.write(`data: ${JSON.stringify({ type: 'connected', units: unidades, jornada, timestamp: ultimaMarcaTiempoDatos })}\n\n`);

    sseClients.add(res);

    req.on('close', () => {
        sseClients.delete(res);
    });
});

// Ping de mantenimiento cada 15 segundos para túneles y routers móviles
setInterval(() => {
    for (const client of sseClients) {
        try {
            client.write(': ping\n\n');
        } catch (e) {
            sseClients.delete(client);
        }
    }
}, 15000);

// Timer en segundo plano: verificar cada 30 segundos si cruzamos la medianoche
setInterval(() => {
    try {
        const fechaHoy = getFechaActualISO();
        if (fs.existsSync(JORNADA_FILE)) {
            const data = JSON.parse(fs.readFileSync(JORNADA_FILE, 'utf8'));
            if (data.fecha && data.fecha !== fechaHoy) {
                console.log(`[Medianoche] Detectado cambio de día de ${data.fecha} a ${fechaHoy}. Ejecutando cierre...`);
                ejecutarRolloverMedianoche(data.fecha, fechaHoy);
            }
        } else {
            getJornadaActual();
        }
    } catch (err) {
        console.error('Error en monitor de medianoche:', err);
    }
}, 30000);

// Configuración de almacenamiento para fotos de evidencia
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname) || '.jpg';
        cb(null, `evidencia_${Date.now()}_${Math.floor(Math.random() * 10000)}${ext}`);
    }
});
const upload = multer({ storage, limits: { fileSize: 30 * 1024 * 1024 } });

// --- ENDPOINTS API ---

// 1. Obtener jornada activa y cuenta regresiva a medianoche
app.get('/api/jornada', (req, res) => {
    const jornada = getJornadaActual();
    const unidades = getUnidades();
    const counts = { total: unidades.length, mayor: 0, proceso: 0, listo: 0, costo_acumulado: 0 };
    unidades.forEach(u => {
        if (counts[u.estado] !== undefined) counts[u.estado]++;
        counts.costo_acumulado += (Number(u.costo) || 0);
    });

    const now = new Date();
    const medianoche = new Date(now);
    medianoche.setHours(24, 0, 0, 0);
    const msRestantes = Math.max(0, medianoche - now);
    const horasRestantes = Math.floor(msRestantes / (1000 * 60 * 60));
    const minsRestantes = Math.floor((msRestantes % (1000 * 60 * 60)) / (1000 * 60));

    res.json({
        success: true,
        jornada,
        conteo_actual: counts,
        corte_automatico_en: `${horasRestantes}h ${minsRestantes}m (12:00 AM Medianoche)`
    });
});

// 2. Registrar movimiento en la jornada de hoy
app.post('/api/jornada/movimiento', (req, res) => {
    const { unidad_id, tipo, descripcion, autor } = req.body;
    if (!descripcion) return res.status(400).json({ error: 'Falta descripción' });
    const mov = registrarMovimientoJornada(unidad_id || 'GENERAL', tipo || 'nota', descripcion, autor);
    res.json({ success: true, movimiento: mov });
});

// 3. Obtener todas las unidades (Consulta de lectura pura, sin re-escrituras)
app.get('/api/unidades', async (req, res) => {
    getJornadaActual(); // valida medianoche si aplica
    let unidades = [];
    if (dbERP && typeof dbERP.obtenerUnidadesTaller === 'function') {
        try {
            unidades = await dbERP.obtenerUnidadesTaller();
        } catch(e) {
            console.warn('[Server] Error leyendo unidades desde PostgreSQL:', e.message);
        }
    }
    if (!unidades || unidades.length === 0) {
        unidades = getUnidades();
    }
    res.json({ success: true, count: unidades.length, data: unidades, dataTimestamp: ultimaMarcaTiempoDatos });
});

// 4. Guardar / sincronizar todas las unidades (Full Sync)
app.post('/api/unidades', (req, res) => {
    const unidades = req.body;
    if (!Array.isArray(unidades)) {
        return res.status(400).json({ error: 'Se esperaba un arreglo de unidades' });
    }
    const guardadas = saveUnidades(unidades, 'Sincronización Unidades');
    res.json({ success: true, count: guardadas.length, data: guardadas, dataTimestamp: ultimaMarcaTiempoDatos });
});

// --- REGISTRO DE NUEVA DETECCIÓN / UNIDAD A CONSIDERAR (DEBE IR ANTES DE /api/unidad/:id) ---
app.post('/api/unidad/deteccion', async (req, res) => {
    try {
        const { unidad, sucursal, situacion, refacciones, trabajos, prioridad, reportado_por, costo_estimado } = req.body || {};
        const unitId = String(unidad || '').trim();
        if (!unitId) {
            return res.status(400).json({ success: false, error: 'Número de unidad requerido' });
        }

        const hora = getMxTimeStr(new Date(), false);
        const fecha = getMxDateSlash();
        const ahoraIso = new Date().toISOString();
        const descDeteccion = `[DETECCIÓN ${prioridad || 'MEDIA'}] ${situacion || ''}\nRefacciones: ${refacciones || 'Por evaluar'}\nTrabajos: ${trabajos || 'Revisión en patio'}\nReportó: ${reportado_por || 'Supervisor'}`;

        let unidades = getUnidades().filter(x => x && x.id && String(x.id).trim().toLowerCase() !== 'deteccion');
        let archivadas = getUnidadesArchivadas();
        const matchId = (x) => String(x.id || '').trim().toUpperCase() === unitId.toUpperCase();

        let u = unidades.find(matchId);
        const unidadEnRuta = Boolean(archivadas.find(matchId));

        if (u) {
            u.estado = 'considerar';
            u.archivada = false;
            u.en_carretera = unidadEnRuta || Boolean(u.en_carretera);
            u.sucursal = sucursal || u.sucursal || 'Apodaca';
            u.reporte = descDeteccion;
            u.defecto = situacion || u.defecto;
            u.situacion_detectada = situacion || '';
            u.refacciones_requeridas = refacciones || '';
            u.trabajos_requeridos = trabajos || '';
            u.prioridad = prioridad || 'MEDIA';
            u.reportado_por = reportado_por || 'Supervisor';
            if (costo_estimado) u.costo = Number(costo_estimado);
            if (!Array.isArray(u.historial)) u.historial = [];
            u.historial.unshift({
                fecha: `${fecha}, ${hora}`,
                timestamp_iso: ahoraIso,
                evento: `Detección registrada (En operación): ${situacion || ''}`,
                accion: `Detección registrada (En operación): ${situacion || ''}`,
                tipo: 'deteccion',
                autor: reportado_por || 'Supervisor'
            });
        } else {
            u = {
                id: unitId,
                sucursal: sucursal || 'Apodaca',
                estado: 'considerar',
                archivada: false,
                en_carretera: true,
                defecto: situacion || 'Detección técnica para programar en taller',
                reporte: descDeteccion,
                situacion_detectada: situacion || '',
                refacciones_requeridas: refacciones || '',
                trabajos_requeridos: trabajos || '',
                prioridad: prioridad || 'MEDIA',
                reportado_por: reportado_por || 'Supervisor',
                costo: 0,
                costo_refacciones: 0,
                costo_preventivo: 0,
                costo_correctivo: 0,
                folio_almacen: '',
                piezas: [],
                avances: [],
                fecha_ingreso: null,
                fecha_listo: null,
                historial: [{
                    fecha: `${fecha}, ${hora}`,
                    timestamp_iso: ahoraIso,
                    evento: `Detección registrada (En operación): ${situacion || ''}`,
                    accion: `Detección registrada (En operación): ${situacion || ''}`,
                    tipo: 'deteccion',
                    autor: reportado_por || 'Supervisor'
                }]
            };
            unidades.unshift(u);
        }
        u.piezas = [];
        u.folio_almacen = '';
        u.costo_refacciones = 0;
        u.costo_preventivo = 0;
        u.costo_correctivo = 0;
        u.costo = Number(costo_estimado) || 0;

        // Respaldar en tabla dedicada taller_unidades_archivadas si ya estaba liberada para no perder su historial anterior
        if (unidadEnRuta && dbERP && typeof dbERP.guardarUnidadesArchivadasTaller === 'function') {
            await dbERP.guardarUnidadesArchivadasTaller(archivadas).catch(() => {});
        }
        const guardadas = saveUnidades(unidades, reportado_por || 'Detección');
        if (dbERP && typeof dbERP.guardarUnidadesTaller === 'function') {
            await dbERP.guardarUnidadesTaller(guardadas);
        }
        registrarMovimientoJornada(unitId, 'deteccion', `Detección en carretera (${prioridad || 'MEDIA'}): ${situacion || ''}`, reportado_por || 'Supervisor');
        broadcastSSE('units_updated', { units: guardadas, autor: reportado_por || 'Supervisor' });
        return res.json({ success: true, unidad: guardadas.find(matchId) || u, en_carretera: true });
    } catch (err) {
        console.error('[Detección Error]:', err);
        return res.status(500).json({ success: false, error: err.message });
    }
});

// 5. Actualizar una unidad específica
app.post('/api/unidad/:id', (req, res, next) => {
    const unitId = String(req.params.id).trim();
    if (unitId.toLowerCase() === 'deteccion') return next();
    const updates = req.body;
    let unidades = getUnidades();
    let index = unidades.findIndex(u => String(u.id) === unitId);

    if (index === -1) {
        // Verificar si es una unidad archivada / liberada
        let archivadas = getUnidadesArchivadas();
        let archIdx = archivadas.findIndex(u => String(u.id).trim() === unitId);
        if (archIdx !== -1) {
            // Si se está guardando como ACTIVA en taller, reincorporar automáticamente
            if (!updates.archivada && updates.estado !== 'archivada' && updates.estado !== 'liberada') {
                const unidadArch = archivadas.splice(archIdx, 1)[0];
                saveUnidadesArchivadas(archivadas);
                if (dbERP && typeof dbERP.eliminarUnidadArchivadaTaller === 'function') {
                    dbERP.eliminarUnidadArchivadaTaller(unitId).catch(() => {});
                }
                
                // Si la unidad reingresa a taller con un nuevo folio, no arrastrar refacciones anteriores
                const esNuevoFolio = updates.folio_almacen && String(updates.folio_almacen).trim() !== String(unidadArch.folio_almacen || '').trim();
                const ahoraIso = new Date().toISOString();
                const reincorporada = {
                    ...unidadArch,
                    ...updates,
                    archivada: false,
                    reincorporada: true,
                    estado: updates.estado || 'proceso',
                    fecha_ingreso: updates.fecha_ingreso || ahoraIso,
                    fecha_listo: (updates.estado === 'listo') ? (updates.fecha_listo || ahoraIso) : null,
                    piezas: esNuevoFolio ? [] : (updates.piezas || []),
                    costo_refacciones: esNuevoFolio ? 0 : (Number(updates.costo_refacciones) || 0),
                    costo_preventivo: esNuevoFolio ? 0 : (Number(updates.costo_preventivo) || 0),
                    costo_correctivo: esNuevoFolio ? 0 : (Number(updates.costo_correctivo) || 0)
                };
                delete reincorporada.fecha_salida;
                delete reincorporada.hora_salida;
                delete reincorporada.motivo_salida;
                delete reincorporada.notas_salida;
                unidades.unshift(reincorporada);
                saveUnidades(unidades, 'Reincorporación / Alta');
                try { sincronizarFoliosConAlmacen('Reincorporación Unidad ' + unitId); } catch(e) {}
                registrarMovimientoJornada(unitId, 'alta', `Unidad ${unitId} reingresó a taller (${reincorporada.estado.toUpperCase()})`);
                broadcastSSE('unit_updated', { unit: reincorporada, action: 'reincorporada' });
                return res.json({ success: true, action: 'reincorporated', data: reincorporada });
            } else {
                archivadas[archIdx] = { ...archivadas[archIdx], ...updates };
                saveUnidadesArchivadas(archivadas);
                return res.json({ success: true, action: 'updated_archived', data: archivadas[archIdx] });
            }
        }

        const ahoraIso = new Date().toISOString();
        const nueva = {
            id: unitId,
            sucursal: updates.sucursal || 'Apodaca',
            estado: updates.estado || 'proceso',
            defecto: updates.defecto || updates.reporte || 'Sin especificar',
            notas: updates.notas || '',
            reporte: updates.reporte || updates.defecto || 'Sin especificar',
            costo: updates.costo || 0,
            fechaRefaccion: updates.fechaRefaccion || '',
            categoriaFalla: updates.categoriaFalla || 'General',
            fecha_ingreso: updates.fecha_ingreso || ahoraIso,
            fecha_listo: (updates.estado === 'listo') ? (updates.fecha_listo || ahoraIso) : null,
            piezas: updates.piezas || [],
            historial: updates.historial || [{
                fecha: new Date().toLocaleString('es-MX'),
                timestamp_iso: ahoraIso,
                evento: `Unidad registrada (${updates.estado || 'proceso'})`,
                tipo: 'alta',
                autor: 'Móvil'
            }]
        };
        unidades.unshift(nueva);
        saveUnidades(unidades);
        try { sincronizarFoliosConAlmacen('Alta Unidad ' + unitId); } catch(e) {}
        registrarMovimientoJornada(unitId, 'alta', `Unidad ${unitId} registrada en taller (${nueva.estado.toUpperCase()})`);
        return res.json({ success: true, action: 'created', data: nueva });
    }

    const estadoPrevio = unidades[index].estado;
    const folioPrevio = String(unidades[index].folio_almacen || '').trim();
    const folioNuevo = String(updates.folio_almacen !== undefined ? updates.folio_almacen : folioPrevio).trim();

    if (folioNuevo && folioPrevio && folioNuevo !== folioPrevio) {
        // El folio cambió a uno nuevo: limpiar piezas y costos del folio previo
        unidades[index].piezas = [];
        unidades[index].costo_refacciones = 0;
        unidades[index].costo_preventivo = 0;
        unidades[index].costo_correctivo = 0;
        unidades[index].costo = 0;
        delete updates.piezas;
        delete updates.costo_refacciones;
        delete updates.costo;
    } else if (folioNuevo) {
        // Asegurar que solo se conserven piezas que coincidan exactamente con el folio activo
        if (Array.isArray(updates.piezas)) {
            updates.piezas = updates.piezas.filter(pz => {
                const pzF = String(pz.folio_almacen || pz.folio || '').trim();
                return pzF === folioNuevo;
            });
            updates.costo_refacciones = updates.piezas.reduce((s, p) => s + (Number(p.costo_total) || 0), 0);
        }
        if (Array.isArray(unidades[index].piezas)) {
            unidades[index].piezas = unidades[index].piezas.filter(pz => {
                const pzF = String(pz.folio_almacen || pz.folio || '').trim();
                return pzF === folioNuevo;
            });
            unidades[index].costo_refacciones = unidades[index].piezas.reduce((s, p) => s + (Number(p.costo_total) || 0), 0);
        }
    }
    unidades[index] = { ...unidades[index], ...updates };
    if (!unidades[index].fecha_ingreso && estadoPrevio === 'considerar' && unidades[index].estado !== 'considerar') {
        unidades[index].fecha_ingreso = new Date().toISOString();
    }
    if (unidades[index].estado === 'listo' && (estadoPrevio !== 'listo' || !unidades[index].fecha_listo)) {
        unidades[index].fecha_listo = updates.fecha_listo || new Date().toISOString();
    } else if (updates.estado && updates.estado !== 'listo') {
        unidades[index].fecha_listo = null;
    }
    saveUnidades(unidades);
    if (updates.folio_almacen && (!folioPrevio || String(updates.folio_almacen).trim() !== String(folioPrevio).trim())) {
        try { sincronizarFoliosConAlmacen('Cambio Folio Unidad ' + unitId); } catch(e) {}
    }

    // Si cambió de estado, registrar en movimientos de hoy
    if (updates.estado && updates.estado !== estadoPrevio) {
        registrarMovimientoJornada(unitId, 'cambio_estatus', `Unidad ${unitId} cambió de '${estadoPrevio}' a '${updates.estado}'`);
    } else {
        registrarMovimientoJornada(unitId, 'actualizacion', `Unidad ${unitId}: ${updates.reporte || 'Avance actualizado'}`);
    }

    res.json({ success: true, action: 'updated', data: unidades[index] });
});

// 5.9 LISTADO COMPLETO DE UNIDADES DE LA FLOTA (TALLER + ARCHIVADAS + REMOLQUES + ALMACÉN + RESCATES + PREVENTIVOS)
app.get('/api/flota/unidades', (req, res) => {
    try {
        const unidades = getUnidades();
        const archivadas = getUnidadesArchivadas();
        const remolques = getRemolques();
        const rescates = getRescates();
        const preventivos = getPreventivos();
        const almacenData = getAlmacenData();
        const movimientos = almacenData.movimientos || [];

        const mapaUnidades = new Map();

        unidades.forEach(u => {
            const id = String(u.id || '').trim();
            if (!id) return;
            mapaUnidades.set(id, {
                id,
                tipo_vehiculo: 'tracto',
                sucursal: u.sucursal || 'Patio',
                estado: u.estado || 'proceso',
                en_taller: true,
                archivada: false,
                defecto: u.defecto || u.reporte || 'En Taller',
                folio: u.folio_almacen || '',
                costo_refacciones: Number(u.costo_refacciones) || 0
            });
        });

        archivadas.forEach(u => {
            const id = String(u.id || '').trim();
            if (!id || mapaUnidades.has(id)) return;
            mapaUnidades.set(id, {
                id,
                tipo_vehiculo: 'tracto',
                sucursal: u.sucursal || 'Patio',
                estado: 'archivada',
                en_taller: false,
                archivada: true,
                defecto: u.defecto || u.reporte || 'Liberada a Viaje',
                folio: u.folio_almacen || '',
                costo_refacciones: Number(u.costo_refacciones) || 0
            });
        });

        remolques.forEach(r => {
            const id = String(r.id || '').trim();
            if (!id || mapaUnidades.has(id)) return;
            mapaUnidades.set(id, {
                id,
                tipo_vehiculo: 'remolque',
                sucursal: r.sucursal || 'Apodaca',
                estado: r.estado || 'proceso',
                en_taller: true,
                archivada: false,
                defecto: r.defecto || r.reporte || r.tipo || 'Caja / Remolque',
                folio: r.folio_almacen || '',
                costo_refacciones: Number(r.costo_refacciones || r.costo) || 0
            });
        });

        rescates.forEach(rc => {
            const uId = String(rc.unidad || '').trim();
            if (!uId || mapaUnidades.has(uId)) return;
            mapaUnidades.set(uId, {
                id: uId,
                tipo_vehiculo: 'tracto',
                sucursal: rc.sucursal || 'Ruta',
                estado: 'operativa',
                en_taller: false,
                archivada: true,
                defecto: rc.falla_reportada || 'Rescate Carretero',
                folio: rc.folio || '',
                costo_refacciones: Number(rc.costo_real || rc.costo_estimado) || 0
            });
        });

        preventivos.forEach(pr => {
            const uId = String(pr.unidad || '').trim();
            if (!uId || mapaUnidades.has(uId)) return;
            mapaUnidades.set(uId, {
                id: uId,
                tipo_vehiculo: 'tracto',
                sucursal: pr.ubicacion || 'Flota CESS',
                estado: 'operativa',
                en_taller: false,
                archivada: true,
                defecto: `${pr.marca || ''} ${pr.tipo_tracto || ''}`.trim() || 'Mantenimiento Preventivo',
                folio: '',
                costo_refacciones: 0
            });
        });

        movimientos.forEach(m => {
            if (m.anulado) return;
            const uId = String(m.unidad_camion || m.unidad || '').trim();
            if (!uId || ['CONSUMIBLE', 'TALLER', 'TEST-UNIDAD'].includes(uId.toUpperCase())) return;
            if (!mapaUnidades.has(uId)) {
                mapaUnidades.set(uId, {
                    id: uId,
                    tipo_vehiculo: 'tracto',
                    sucursal: 'Flota CESS',
                    estado: 'operativa',
                    en_taller: false,
                    archivada: true,
                    defecto: 'Mantenimiento en Flota',
                    folio: m.folio || '',
                    costo_refacciones: 0
                });
            }
        });

        const lista = Array.from(mapaUnidades.values()).sort((a, b) => {
            return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
        });

        res.json({ success: true, count: lista.length, unidades: lista });
    } catch(err) {
        console.error('Error obteniendo unidades de flota:', err);
        res.status(500).json({ error: err.message });
    }
});

// 6. HISTORIAL CLÍNICO DÍA POR DÍA DE UNA UNIDAD (AUDITORÍA PROFUNDA Y COMPLETA)
app.get('/api/unidad/:id/historial-diario', (req, res) => {
    try {
        const rawInput = String(req.params.id || '').trim();
        if (!rawInput) return res.status(400).json({ error: 'ID de unidad requerido' });

        // Normalizar prefijos comunes como "CTS7", "CTS-77", "UNIDAD 7", "#77"
        let rawId = rawInput.replace(/^(?:UNIDAD|TRACTOR|REMOLQUE|CAJA|CTS)[\s\-_#]*/i, '').replace(/^#/, '').trim();
        if (!rawId) rawId = rawInput;

        const rawUpper = rawId.toUpperCase();
        const inputUpper = rawInput.toUpperCase();
        const cleanId = rawUpper.replace(/^0+/, '') || rawUpper;
        const isPureNumeric = /^\d+$/.test(rawId);
        const cleanNum = isPureNumeric ? cleanId : '';

        const unidades = getUnidades();
        const archivadas = getUnidadesArchivadas();
        const remolques = getRemolques();
        const rescates = getRescates();
        const preventivos = getPreventivos();
        const preventivosBit = getBitacoraPreventivos();
        const bitacoras = getBitacoras();
        const almacenData = getAlmacenData();
        const catalog = almacenData.catalog || {};
        const movimientos = almacenData.movimientos || [];

        // Coincidencia estricta y segura (sin falsos positivos como '7' -> '77')
        const coincideExacto = (testId) => {
            if (!testId) return false;
            const s = String(testId).trim().toUpperCase();
            return s === rawUpper || s === inputUpper;
        };
        const coincideId = (testId) => {
            if (!testId) return false;
            const s = String(testId).trim().toUpperCase();
            if (s === rawUpper || s === inputUpper) return true;
            const sNorm = s.replace(/^(?:UNIDAD|TRACTOR|REMOLQUE|CAJA|CTS)[\s\-_#]*/i, '').replace(/^#/, '').trim();
            if (sNorm === rawUpper || sNorm === cleanId) return true;
            if (cleanNum && /^\d+$/.test(sNorm)) {
                const sNum = sNorm.replace(/^0+/, '') || sNorm;
                return cleanNum === sNum;
            }
            return false;
        };

        // Buscar primero coincidencia exacta y luego normalizada (sin ceros a la izquierda)
        const buscarMejor = (lista, getIdFn = x => x.id) => {
            return lista.find(x => coincideExacto(getIdFn(x))) || lista.find(x => coincideId(getIdFn(x)));
        };

        let u = buscarMejor(unidades);
        let esActiva = Boolean(u);
        let esRemolque = false;

        const todasArchivadas = archivadas.filter(x => coincideId(x.id));
        if (!u && todasArchivadas.length > 0) {
            u = todasArchivadas.find(x => coincideExacto(x.id)) || todasArchivadas[0];
        }

        if (!u) {
            const rem = buscarMejor(remolques);
            if (rem) {
                esRemolque = true;
                esActiva = true;
                u = {
                    ...rem,
                    reporte: rem.reporte || rem.defecto,
                    avances: Array.isArray(rem.avances) ? rem.avances : [],
                    historial: Array.isArray(rem.historial) ? rem.historial : []
                };
            }
        }

        // Rescates carreteros asociados a esta unidad
        const rescatesUnidad = rescates.filter(rc => coincideId(rc.unidad));

        // Mantenimiento preventivo actual e histórico
        const preventivoActual = buscarMejor(preventivos, pr => pr.unidad) || null;
        const preventivosHistorico = preventivosBit.filter(pb => coincideId(pb.unidad));

        // Búsqueda en bitácoras históricas y registros archivados para recopilar antecedentes
        const antecedentesIntervenciones = [];
        const vistosAnt = new Set();

        todasArchivadas.forEach(arch => {
            const key = `arch_${arch.fecha_salida || ''}_${arch.folio_almacen || ''}_${arch.defecto || ''}`;
            if (vistosAnt.has(key)) return;
            vistosAnt.add(key);
            antecedentesIntervenciones.push({
                origen: 'liberacion',
                fecha: arch.fecha_salida || arch.fecha_ingreso || 'Histórico',
                hora: arch.hora_salida || '',
                titulo_jornada: arch.motivo_salida || 'Salida de Taller / Liberación',
                responsable: arch.mecanico || 'Jefe de Taller',
                estado: 'archivada',
                defecto: arch.reporte || arch.defecto || 'Intervención de Taller',
                sucursal: arch.sucursal || 'Apodaca',
                folio: arch.folio_almacen || '',
                costo: Number(arch.costo_refacciones || arch.costo) || 0,
                km_salida: arch.km_salida || null,
                notas_salida: arch.notas_salida || ''
            });
        });

        bitacoras.forEach(b => {
            (b.unidades || []).forEach(uSnap => {
                if (coincideId(uSnap.id)) {
                    antecedentesIntervenciones.push({
                        origen: 'bitacora',
                        fecha: b.fecha,
                        hora: b.hora || '',
                        titulo_jornada: b.titulo || ('Jornada ' + b.fecha),
                        responsable: b.responsable || 'Jefe de Taller',
                        estado: uSnap.estado || 'proceso',
                        defecto: uSnap.defecto || uSnap.reporte || 'Intervención de Taller',
                        sucursal: uSnap.sucursal || 'Patio',
                        folio: uSnap.folio_almacen || '',
                        costo: Number(uSnap.costo_refacciones || uSnap.costo) || 0
                    });
                    if (!u) {
                        u = { ...uSnap, historial: uSnap.historial || [], avances: uSnap.avances || [] };
                    }
                }
            });
        });

        // Buscar movimientos de refacciones en almacén para esta unidad
        const movsUnidad = movimientos.filter(m => {
            if (m.anulado) return false;
            const mU = String(m.unidad_camion || m.unidad || '').trim();
            return coincideId(mU);
        });

        if (!u) {
            if (movsUnidad.length > 0 || rescatesUnidad.length > 0 || preventivoActual || preventivosHistorico.length > 0) {
                u = {
                    id: rawId,
                    sucursal: (preventivoActual && preventivoActual.ubicacion) || (rescatesUnidad[0] && rescatesUnidad[0].sucursal) || 'Flota CESS',
                    estado: 'operativa',
                    defecto: (rescatesUnidad[0] && rescatesUnidad[0].falla_reportada) || 'Unidad en Operación / Flota',
                    reporte: movsUnidad.length > 0 ? 'Historial recopilado desde Almacén Central y Control de Flota' : 'Registro recopilado de Control Preventivo / Rescates',
                    costo: 0,
                    costo_refacciones: 0,
                    folio_almacen: (movsUnidad[0] && movsUnidad[0].folio) || (rescatesUnidad[0] && rescatesUnidad[0].folio) || '',
                    archivada: true,
                    historial: [],
                    avances: [],
                    piezas: []
                };
            } else {
                return res.status(404).json({ error: `Unidad ${rawInput} no encontrada en taller, remolques, preventivos ni almacén` });
            }
        }

        // Desglose detallado de refacciones instaladas con precio sin IVA y con IVA 16%
        let costoTotalSinIva = 0;
        const foliosSet = new Set();
        if (u.folio_almacen) foliosSet.add(String(u.folio_almacen).trim());
        todasArchivadas.forEach(a => { if (a.folio_almacen) foliosSet.add(String(a.folio_almacen).trim()); });

        let refaccionesDesglosadas = movsUnidad.filter(m => m.tipo === 'S' || m.tipo === 'E/S' || !m.tipo).map(m => {
            if (m.folio) foliosSet.add(String(m.folio).trim());
            const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
            const pu = Number(m.precio_unitario) || Number(m.costo_unitario) || Number(itemCat.precio_unitario) || Number(itemCat.precio_sin_iva) || 0;
            const cant = Number(m.cantidad) || 1;
            const totalSin = Math.round((Number(m.costo_total) || (pu * cant)) * 100) / 100;
            const totalCon = Math.round(totalSin * 1.16 * 100) / 100;
            costoTotalSinIva = Math.round((costoTotalSinIva + totalSin) * 100) / 100;

            return {
                id: m.id,
                fecha: m.fecha || '',
                hora: m.hora || '',
                folio: m.folio || 'S/F',
                cantidad: cant,
                numero_parte: m.numero_parte || itemCat.numero_parte || 'S/N',
                descripcion: m.descripcion || itemCat.descripcion || 'Refacción',
                marca: m.marca || itemCat.marca || 'GENÉRICA',
                ubicacion: m.ubicacion || 'Almacén Central',
                solicitante: m.solicitante || 'Mecánico / Taller',
                precio_unitario: pu,
                costo_total_sin_iva: totalSin,
                costo_total_con_iva: totalCon,
                tipo_trabajo: m.tipo_trabajo || 'correctivo'
            };
        });

        // Fallback si la unidad/remolque tiene piezas capturadas directo en taller y no están en Almacén
        if (refaccionesDesglosadas.length === 0 && Array.isArray(u.piezas) && u.piezas.length > 0) {
            refaccionesDesglosadas = u.piezas.map((pz, idx) => {
                const fol = pz.folio_almacen || pz.folio || u.folio_almacen || 'S/F';
                if (fol && fol !== 'S/F') foliosSet.add(String(fol).trim());
                const pu = Number(pz.precio_unitario) || 0;
                const cant = Number(pz.cantidad) || 1;
                const totalSin = Math.round((Number(pz.costo_total) || (pu * cant)) * 100) / 100;
                const totalCon = Math.round(totalSin * 1.16 * 100) / 100;
                costoTotalSinIva = Math.round((costoTotalSinIva + totalSin) * 100) / 100;
                return {
                    id: pz.id || ('pz_u_' + idx),
                    fecha: pz.fecha_recepcion || pz.fecha || u.fecha || '',
                    hora: pz.hora_recepcion || '',
                    folio: fol,
                    cantidad: cant,
                    numero_parte: pz.numero_parte || 'S/N',
                    descripcion: pz.descripcion || 'Refacción',
                    marca: pz.marca || 'GENÉRICA',
                    ubicacion: 'Taller',
                    solicitante: pz.solicitante || u.mecanico || 'Taller',
                    precio_unitario: pu,
                    costo_total_sin_iva: totalSin,
                    costo_total_con_iva: totalCon,
                    tipo_trabajo: 'correctivo'
                };
            });
        }

        const costoTotalConIva = Math.round(costoTotalSinIva * 1.16 * 100) / 100;

        // Agrupar refacciones e importes por Folio / Orden de Trabajo
        const mapaFolios = new Map();
        Array.from(foliosSet).forEach(fol => {
            if (!fol) return;
            mapaFolios.set(fol, {
                folio: fol,
                fecha_inicio: '',
                fecha_fin: '',
                total_piezas: 0,
                total_lineas: 0,
                costo_sin_iva: 0,
                costo_con_iva: 0,
                solicitantes: new Set(),
                piezas: []
            });
        });

        refaccionesDesglosadas.forEach(r => {
            const fol = String(r.folio || 'S/F').trim() || 'S/F';
            if (!mapaFolios.has(fol)) {
                mapaFolios.set(fol, {
                    folio: fol,
                    fecha_inicio: '',
                    fecha_fin: '',
                    total_piezas: 0,
                    total_lineas: 0,
                    costo_sin_iva: 0,
                    costo_con_iva: 0,
                    solicitantes: new Set(),
                    piezas: []
                });
            }
            const g = mapaFolios.get(fol);
            g.piezas.push(r);
            g.total_lineas += 1;
            g.total_piezas += (Number(r.cantidad) || 1);
            g.costo_sin_iva = Math.round((g.costo_sin_iva + (Number(r.costo_total_sin_iva) || 0)) * 100) / 100;
            g.costo_con_iva = Math.round((g.costo_con_iva + (Number(r.costo_total_con_iva) || 0)) * 100) / 100;
            if (r.solicitante) g.solicitantes.add(r.solicitante);
            if (r.fecha) {
                if (!g.fecha_inicio || r.fecha < g.fecha_inicio) g.fecha_inicio = r.fecha;
                if (!g.fecha_fin || r.fecha > g.fecha_fin) g.fecha_fin = r.fecha;
            }
        });

        const foliosAgrupados = Array.from(mapaFolios.values()).map(g => ({
            folio: g.folio,
            fecha_inicio: g.fecha_inicio || u.fecha_ingreso || '',
            fecha_fin: g.fecha_fin || g.fecha_inicio || '',
            total_piezas: g.total_piezas,
            total_lineas: g.total_lineas,
            costo_sin_iva: g.costo_sin_iva,
            costo_con_iva: g.costo_con_iva,
            solicitantes: Array.from(g.solicitantes),
            piezas: g.piezas
        })).sort((a, b) => (b.fecha_fin || '').localeCompare(a.fecha_fin || '') || String(b.folio).localeCompare(String(a.folio), undefined, { numeric: true }));

        // Construir eventos de la línea de tiempo (HUMANOS, SIN BASURA TÉCNICA NI DUPLICADOS)
        const eventos = [];

        // 1. Refacciones instaladas
        refaccionesDesglosadas.forEach(r => {
            let fechaTexto = r.fecha;
            const matchF = String(r.fecha).match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (matchF) {
                fechaTexto = `${matchF[3]}/${matchF[2]}/${matchF[1]}`;
            }
            eventos.push({
                id: 'ev_ref_' + r.id,
                tipo: 'refaccion',
                fecha: `${fechaTexto}${r.hora ? ', ' + r.hora : ''}`,
                fechaRaw: r.fecha,
                hora: r.hora,
                autor: r.solicitante || 'Almacén Central',
                titulo: `${r.cantidad} PZ - ${r.descripcion}`,
                subtitulo: `N/P: ${r.numero_parte} | Marca: ${r.marca} | Folio: #${r.folio}`,
                evento: `Refacción despachada en Folio #${r.folio} (${r.cantidad} pz, N/P: ${r.numero_parte}). Subtotal: $${r.costo_total_sin_iva.toFixed(2)} MXN (+16% IVA: $${r.costo_total_con_iva.toFixed(2)} MXN).`,
                costo_sin_iva: r.costo_total_sin_iva,
                costo_con_iva: r.costo_total_con_iva,
                folio: r.folio,
                cantidad: r.cantidad,
                numero_parte: r.numero_parte,
                descripcion: r.descripcion,
                marca: r.marca
            });
        });

        // 2. Avances técnicos, comentarios y dictados
        const textosAvancesSet = new Set();
        (u.avances || []).forEach(av => {
            if (av.texto) textosAvancesSet.add(av.texto.trim().toLowerCase());
            eventos.push({
                id: av.id || ('ev_av_' + Math.random()),
                tipo: 'avance',
                fecha: `${av.fecha || ''}${av.hora ? ', ' + av.hora : ''}`,
                fechaRaw: av.fecha,
                hora: av.hora,
                autor: av.autor || av.mecanico || 'Mecánico / Taller',
                titulo: `Avance Técnico${av.mecanico ? ' (' + av.mecanico + ')' : ''}`,
                evento: av.texto || 'Avance registrado en taller.',
                foto: av.foto || null,
                porcentaje: av.porcentaje
            });
        });

        // 3. Notas previas, comentarios y movimientos de estado (filtrando almacen_sync y duplicados)
        const historialCombinado = [
            ...(u.historial || []),
            ...todasArchivadas.flatMap(a => (a.id !== u.id ? [] : (a.historial || [])))
        ];
        const historialVistos = new Set();
        historialCombinado.forEach(h => {
            if (!h || !h.evento) return;
            if (h.tipo === 'almacen_sync') return;
            if (h.tipo === 'almacen_salida' && refaccionesDesglosadas.length > 0) return;
            // Evitar mostrar doble los avances que ya están en u.avances
            if (h.tipo === 'avance_reparacion' && textosAvancesSet.size > 0) {
                const matchDup = Array.from(textosAvancesSet).some(t => h.evento.toLowerCase().includes(t));
                if (matchDup) return;
            }
            const hKey = `${h.fecha || ''}_${h.tipo || ''}_${h.evento}`;
            if (historialVistos.has(hKey)) return;
            historialVistos.add(hKey);

            let tit = 'Nota / Comentario de Taller';
            let tipoEv = h.tipo || 'nota';
            if (h.tipo === 'cambio_estatus' || h.tipo === 'movimiento_kanban') {
                tit = 'Actualización de Estatus';
                tipoEv = 'cambio_estatus';
            } else if (h.tipo === 'vinculacion_almacen') {
                tit = 'Folio de Mantenimiento';
                tipoEv = 'vinculacion_almacen';
            } else if (h.tipo === 'clasificacion_pieza') {
                tit = 'Clasificación de Refacción';
            } else if (h.tipo === 'alta') {
                tit = 'Ingreso a Taller';
                tipoEv = 'ingreso';
            } else if (h.tipo === 'avance_reparacion') {
                tit = 'Avance Técnico';
                tipoEv = 'avance';
            }

            eventos.push({
                id: 'ev_h_' + Math.random(),
                tipo: tipoEv,
                fecha: h.fecha,
                autor: h.autor || 'Jefe de Taller',
                titulo: tit,
                evento: h.evento,
                foto: h.foto || null
            });
        });

        // 4. Rescates Carreteros (SOS en Ruta)
        rescatesUnidad.forEach(rc => {
            eventos.push({
                id: 'ev_rc_' + rc.id,
                tipo: 'rescate',
                fecha: `${rc.fecha || ''}${rc.hora_reporte ? ', ' + rc.hora_reporte : ''}`,
                hora: rc.hora_reporte || '',
                autor: rc.mecanico_asignado || rc.proveedor_externo || 'Auxilio Carretero',
                titulo: `Rescate Carretero ${rc.folio || ''} (${rc.estatus || rc.estado || 'EN RUTA'})`,
                evento: `Falla: ${rc.falla_reportada || 'Auxilio en ruta'}. ${rc.carretera ? 'Carretera: ' + rc.carretera + (rc.kilometro ? ' KM ' + rc.kilometro : '') + '. ' : ''}${rc.operador ? 'Operador: ' + rc.operador + '. ' : ''}${(rc.costo_real || rc.costo_estimado) ? 'Costo: $' + Number(rc.costo_real || rc.costo_estimado).toFixed(2) + ' MXN.' : ''}`
            });
        });

        // 5. Servicios Preventivos Históricos (Bitácora PM)
        preventivosHistorico.forEach(pb => {
            eventos.push({
                id: 'ev_pm_' + (pb.id || Math.random()),
                tipo: 'preventivo',
                fecha: pb.fecha || '',
                autor: 'Control Preventivo PM',
                titulo: `Mantenimiento Preventivo (${pb.tipo_tracto || 'Unidad'})`,
                evento: `${pb.observaciones || 'Servicio Preventivo'} • KM registrado: ${Number(pb.km_actual || 0).toLocaleString('en-US')} km${pb.costo_sin_iva ? ' • Costo: $' + Number(pb.costo_sin_iva).toFixed(2) + ' MXN s/IVA' : ''}.`
            });
        });

        // 6. Ingreso a taller
        if (u.fecha_ingreso || u.fechaIngreso) {
            eventos.push({
                id: 'ev_ingreso_' + u.id,
                tipo: 'ingreso',
                fecha: u.fecha_ingreso || u.fechaIngreso,
                autor: 'Recepción Taller',
                titulo: esRemolque ? 'Ingreso de Caja / Remolque' : 'Ingreso a Taller',
                evento: `Unidad ingresada en patio ${u.sucursal || 'Apodaca'}. Diagnóstico inicial: ${u.defecto || u.reporte || 'Revisión general'}.`
            });
        }

        // 7. Salida / Liberación a viaje
        if (u.fecha_salida || u.motivo_salida) {
            eventos.push({
                id: 'ev_salida_' + u.id,
                tipo: 'salida',
                fecha: `${u.fecha_salida || ''}${u.hora_salida ? ', ' + u.hora_salida : ''}`,
                autor: 'Control de Flota',
                titulo: 'Liberación a Viaje / Salida de Taller',
                evento: `Unidad liberada de taller. Motivo: ${u.motivo_salida || 'Asignada a viaje'}.${u.km_salida ? ' Kilometraje: ' + u.km_salida + ' km.' : ''}${u.notas_salida ? ' Notas: ' + u.notas_salida : ''}`
            });
        }

        // Agrupación por día y ordenamiento cronológico descendente
        const mapaDias = new Map();

        eventos.forEach(ev => {
            let fechaISO = '';
            let fechaTexto = 'Sin Fecha';

            const matchFecha = String(ev.fecha || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
            const matchISO = String(ev.fecha || '').match(/^(\d{4})-(\d{2})-(\d{2})/);

            if (matchFecha) {
                const d = matchFecha[1].padStart(2, '0');
                const m = matchFecha[2].padStart(2, '0');
                let y = matchFecha[3];
                if (y.length === 2) y = '20' + y;
                fechaISO = `${y}-${m}-${d}`;
                fechaTexto = `${d}/${m}/${y}`;
            } else if (matchISO) {
                fechaISO = `${matchISO[1]}-${matchISO[2]}-${matchISO[3]}`;
                fechaTexto = `${matchISO[3]}/${matchISO[2]}/${matchISO[1]}`;
            } else {
                fechaISO = getFechaActualISO();
                fechaTexto = fechaISO;
            }

            if (!mapaDias.has(fechaISO)) {
                mapaDias.set(fechaISO, {
                    fechaISO,
                    fechaTexto,
                    fechaTitulo: formatearFechaTitulo(fechaISO),
                    eventos: []
                });
            }
            mapaDias.get(fechaISO).eventos.push(ev);
        });

        const diasOrdenados = Array.from(mapaDias.values()).sort((a, b) => b.fechaISO.localeCompare(a.fechaISO));

        // Ordenar eventos dentro de cada día
        diasOrdenados.forEach(d => {
            d.eventos.sort((a, b) => {
                const aH = String(a.hora || a.fecha || '');
                const bH = String(b.hora || b.fecha || '');
                return bH.localeCompare(aH);
            });
        });

        const totalAvancesComentarios = eventos.filter(e => e.tipo === 'avance' || e.tipo === 'nota').length;
        const tiemposUnidad = calcularTiemposReparacionItem(u, movimientos);
        const sistemaMecanico = clasificarSistemaMecanicoItem(u);

        res.json({
            success: true,
            unidad: {
                id: u.id,
                es_remolque: esRemolque,
                tipo_vehiculo: esRemolque ? (u.tipo || 'Caja / Remolque') : ((preventivoActual && `${preventivoActual.marca || ''} ${preventivoActual.tipo_tracto || ''}`.trim()) || 'Tractocamión'),
                sucursal: u.sucursal || 'Apodaca',
                estado: u.estado || 'proceso',
                defecto: u.defecto || u.reporte || 'Sin diagnóstico registrado',
                reporte: u.reporte || u.defecto || '',
                notas: u.notas || '',
                mecanico: u.mecanico || '',
                costo: costoTotalSinIva > 0 ? costoTotalSinIva : (Number(u.costo) || 0),
                costo_refacciones_sin_iva: costoTotalSinIva,
                costo_refacciones_con_iva: costoTotalConIva,
                fechaRefaccion: u.fechaRefaccion || 'Sin programar',
                categoriaFalla: u.categoriaFalla || u.sistema || 'General',
                sistema_mecanico: sistemaMecanico,
                piezas: refaccionesDesglosadas,
                avances: u.avances || [],
                archivada: Boolean(u.archivada || !esActiva),
                en_taller: esActiva,
                fecha_ingreso: u.fecha_ingreso || u.fechaIngreso || (tiemposUnidad ? tiemposUnidad.fecha_ingreso_iso : null),
                fecha_listo: u.fecha_listo || (tiemposUnidad && tiemposUnidad.terminada ? tiemposUnidad.fecha_fin_iso : null),
                fecha_salida: u.fecha_salida || null,
                hora_salida: u.hora_salida || null,
                motivo_salida: u.motivo_salida || null,
                km_salida: u.km_salida || null,
                folio_almacen: u.folio_almacen || (foliosSet.size > 0 ? Array.from(foliosSet)[0] : '')
            },
            resumen: {
                dias_con_actividad: diasOrdenados.length,
                total_eventos: eventos.length,
                total_refacciones: refaccionesDesglosadas.length,
                total_piezas_fisicas: refaccionesDesglosadas.reduce((acc, r) => acc + (Number(r.cantidad) || 1), 0),
                costo_sin_iva: costoTotalSinIva,
                costo_con_iva: costoTotalConIva,
                total_avances: totalAvancesComentarios,
                total_rescates: rescatesUnidad.length,
                total_preventivos: preventivosHistorico.length,
                total_intervenciones: Math.max(1, antecedentesIntervenciones.length),
                folios: Array.from(foliosSet),
                duracion_horas: tiemposUnidad ? tiemposUnidad.horas : null,
                duracion_texto: tiemposUnidad ? tiemposUnidad.duracion_texto : 'Sin registro',
                en_curso: tiemposUnidad ? tiemposUnidad.en_curso : false,
                fecha_ingreso_calculada: tiemposUnidad ? tiemposUnidad.fecha_ingreso_iso : null,
                fecha_listo_calculada: tiemposUnidad && tiemposUnidad.terminada ? tiemposUnidad.fecha_fin_iso : null,
                sistema_mecanico: sistemaMecanico
            },
            refacciones_desglosadas: refaccionesDesglosadas,
            folios_agrupados: foliosAgrupados,
            antecedentes_intervenciones: antecedentesIntervenciones,
            rescates_unidad: rescatesUnidad,
            preventivo_unidad: preventivoActual,
            preventivos_historico: preventivosHistorico,
            dias: diasOrdenados
        });
    } catch(err) {
        console.error('Error generando historial diario:', err);
        res.status(500).json({ error: err.message });
    }
});


// --- 6.5 GESTIÓN DE SALIDA A VIAJE Y UNIDADES ARCHIVADAS ---
app.get('/api/unidades/archivadas', async (req, res) => {
    let archivadas = [];
    if (dbERP && typeof dbERP.obtenerUnidadesArchivadasTaller === 'function') {
        try {
            archivadas = await dbERP.obtenerUnidadesArchivadasTaller();
        } catch(e) {}
    }
    if (!archivadas || archivadas.length === 0) {
        archivadas = getUnidadesArchivadas();
    }
    res.json({ success: true, count: archivadas.length, archivadas });
});

app.post('/api/unidad/:id/liberar', async (req, res) => {
    const unitId = String(req.params.id).trim();
    const { motivo, notas, km_salida, folio, folio_almacen, orden_mantenimiento } = req.body || {};
    let unidades = getUnidades();
    let idx = unidades.findIndex(u => String(u.id).trim() === unitId);

    if (idx === -1 && dbERP && typeof dbERP.obtenerUnidadesTaller === 'function') {
        try {
            const pgUnits = await dbERP.obtenerUnidadesTaller();
            if (Array.isArray(pgUnits) && pgUnits.length > 0) {
                unidades = pgUnits;
                idx = unidades.findIndex(u => String(u.id).trim() === unitId);
            }
        } catch (e) {}
    }

    if (idx === -1) {
        return res.status(404).json({ error: `Unidad ${unitId} no encontrada en el tablero activo` });
    }

    const unidad = unidades[idx];
    let folioFinal = String(folio !== undefined ? folio : (folio_almacen || orden_mantenimiento || unidad.folio_almacen || '')).trim();
    const fechaSalida = getMxDateSlash();
    const horaSalida = getMxTimeStr(new Date(), false);

    if (!folioFinal) {
        folioFinal = `OM-${unitId}-${fechaSalida.replace(/\//g, '')}`;
    }

    const eventoSalida = {
        fecha: fechaSalida,
        hora: horaSalida,
        evento: `Salida de taller: ${motivo || 'Asignada a viaje / Liberada'}. Orden #${folioFinal}. ${notas || ''}`.trim(),
        tipo: 'liberacion',
        km: km_salida || null
    };

    if (!Array.isArray(unidad.historial)) unidad.historial = [];
    unidad.historial.push(eventoSalida);

    if (!Array.isArray(unidad.avances)) unidad.avances = [];
    unidad.avances.unshift({
        fecha: fechaSalida,
        hora: horaSalida,
        texto: ` Unidad liberada de taller con Orden #${folioFinal}: ${motivo || 'Asignada a viaje'}. ${notas || ''}`.trim(),
        mecanico: 'Jefe de Taller',
        porcentaje: 100
    });

    unidad.archivada = true;
    unidad.reincorporada = false;
    unidad.estado = 'listo';
    if (!unidad.fecha_listo) unidad.fecha_listo = new Date().toISOString();
    unidad.fecha_salida = fechaSalida;
    unidad.hora_salida = horaSalida;
    unidad.motivo_salida = motivo || 'Asignada a viaje / Liberada';
    unidad.notas_salida = notas || '';
    if (km_salida) unidad.km_salida = km_salida;

    let archivadas = getUnidadesArchivadas();
    if (dbERP && typeof dbERP.obtenerUnidadesArchivadasTaller === 'function') {
        try {
            const pgArch = await dbERP.obtenerUnidadesArchivadasTaller();
            if (Array.isArray(pgArch) && pgArch.length > 0) {
                const archMap = new Map();
                pgArch.forEach(a => { if (a && a.id) archMap.set(String(a.id).trim().toUpperCase(), a); });
                archivadas.forEach(a => {
                    if (a && a.id && !archMap.has(String(a.id).trim().toUpperCase())) {
                        archMap.set(String(a.id).trim().toUpperCase(), a);
                    }
                });
                archivadas = Array.from(archMap.values());
            }
        } catch (e) {}
    }

    const archIdx = archivadas.findIndex(a => String(a.id).trim() === unitId);
    if (archIdx >= 0) {
        archivadas[archIdx] = { ...archivadas[archIdx], ...unidad };
    } else {
        archivadas.unshift(unidad);
    }

    if (dbERP && dbERP.pool && dbERP.isPostgresAvailable && dbERP.isPostgresAvailable()) {
        try {
            await dbERP.pool.query(
                `UPDATE taller_unidades
                 SET archivada = true,
                     estado = $2,
                     fecha_listo = COALESCE(fecha_listo, $3),
                     fecha_salida = $4,
                     hora_salida = $5,
                     motivo_salida = $6,
                     notas_salida = $7,
                     avances = $8,
                     historial = $9,
                     datos_extra = COALESCE(datos_extra, '{}'::jsonb) || '{"reincorporada": false}'::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $1;`,
                [unitId, unidad.estado, unidad.fecha_listo, fechaSalida, horaSalida, unidad.motivo_salida, unidad.notas_salida, JSON.stringify(unidad.avances), JSON.stringify(unidad.historial)]
            );
        } catch (e) {
            console.error('[Liberar DB Error]:', e.message);
        }
    }

    saveUnidadesArchivadas(archivadas);

    // CANDADO 2: Marcar liberación en Almacén y verificar salidas registradas
    let salidasAlmacenCount = 0;
    try {
        const alm = getAlmacenData();
        const movsSalida = (alm.movimientos || []).filter(m => String(m.folio || '').trim() === folioFinal && !m.anulado && m.tipo === 'S');
        salidasAlmacenCount = movsSalida.length;

        if (!Array.isArray(alm.folios_taller)) alm.folios_taller = [];
        let ft = alm.folios_taller.find(f => String(f.folio || '').trim() === folioFinal);
        if (!ft) {
            ft = {
                folio: folioFinal,
                unidad: unitId,
                solicitante: 'Taller CESS',
                motivo: motivo || 'Salida de taller / Liberada a viaje',
                fecha: fechaSalida,
                hora: horaSalida,
                timestamp: new Date().toISOString()
            };
            alm.folios_taller.push(ft);
        }
        ft.estado_folio = 'LIBERADO';
        ft.estado_taller = 'listo';
        ft.fecha_liberacion = fechaSalida;
        ft.hora_liberacion = horaSalida;
        ft.liberado_por = 'Taller / Salida a Viaje';
        ft.salidas_count = salidasAlmacenCount;
        saveAlmacenData(alm);
    } catch (eAlm) {
        console.error('Error registrando liberación en almacén:', eAlm);
    }

    // Retirar del tablero activo
    unidades.splice(idx, 1);
    saveUnidades(unidades);

    // Sincronizar inmediatamente piezas y costos de Almacén vinculados a esta orden
    try {
        sincronizarFoliosConAlmacen(`Salida Unidad ${unitId} con Orden #${folioFinal}`);
    } catch(e) {}

    // Notificar en tiempo real a todos los clientes (SSE) para retirar la tarjeta de pantalla
    broadcastSSE('unit_released', { unitId, folio: folioFinal, timestamp: Date.now() });
    broadcastSSE('units_updated', { units: unidades, autor: `Salida Unidad ${unitId}`, count: unidades.length });

    // Registrar en movimientos de jornada
    try {
        const jornada = getJornadaActual();
        if (!jornada.movimientos) jornada.movimientos = [];
        jornada.movimientos.unshift({
            id: `mov_lib_${Date.now()}`,
            hora: horaSalida,
            unidad_id: unitId,
            tipo: 'liberacion',
            descripcion: `Unidad ${unitId} liberada de taller: ${motivo || 'Salida a viaje'}`,
            autor: 'Jefe de Taller'
        });
        saveJornada(jornada);
    } catch(e) {}

    res.json({ success: true, mensaje: `Unidad ${unitId} liberada y archivada correctamente`, unidad });
});

app.post('/api/unidad/:id/reincorporar', (req, res) => {
    const unitId = String(req.params.id).trim();
    let archivadas = getUnidadesArchivadas();
    const idx = archivadas.findIndex(a => String(a.id).trim() === unitId);

    if (idx === -1) {
        return res.status(404).json({ error: `Unidad ${unitId} no encontrada en archivo` });
    }

    const unidad = archivadas[idx];
    unidad.archivada = false;
    unidad.reincorporada = true;
    unidad.estado = unidad.estado || 'proceso';

    const fechaReinc = getMxDateSlash();
    const horaReinc = getMxTimeStr(new Date(), false);
    if (!Array.isArray(unidad.historial)) unidad.historial = [];
    unidad.historial.push({
        fecha: fechaReinc,
        hora: horaReinc,
        evento: 'Reincorporada al tablero de taller activo',
        tipo: 'reincorporacion'
    });

    let unidades = getUnidades();
    const existIdx = unidades.findIndex(u => String(u.id).trim() === unitId);
    if (existIdx >= 0) {
        unidades[existIdx] = unidad;
    } else {
        unidades.unshift(unidad);
    }
    archivadas.splice(idx, 1);
    saveUnidadesArchivadas(archivadas);
    if (dbERP && typeof dbERP.eliminarUnidadArchivadaTaller === 'function') {
        dbERP.eliminarUnidadArchivadaTaller(unitId).catch(() => {});
    }
    saveUnidades(unidades);

    res.json({ success: true, mensaje: `Unidad ${unitId} reincorporada al tablero`, unidad });
});

// --- 23.5 ACTUALIZACIÓN BIDIRECCIONAL DE SERVICIOS PREVENTIVOS ---
app.post('/api/preventivo/:unidad/actualizar-servicio', (req, res) => {
    const unidadId = String(req.params.unidad).trim();
    const { km_actual, fecha_realizado, intervalo, tipo_tracto, costo, observaciones } = req.body || {};

    const targetFiles = [
        'combustible_preventivos_cache.json',
        'taller_preventivos.json',
        'diesel_local_cache.json',
        'web/src/data/initial_cache.json'
    ];

    let unidadActualizada = null;

    targetFiles.forEach(relPath => {
        const fullPath = path.join(__dirname, relPath);
        if (!fs.existsSync(fullPath)) return;
        try {
            let content = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
            let list = Array.isArray(content) ? content : (content.preventivos || []);
            let item = list.find(x => String(x.unidad).trim() === unidadId);

            const tracto = tipo_tracto || (item ? item.tipo_tracto : 'Cascadia');
            const isSitrak = String(tracto).toLowerCase().includes('sitrak');
            const inter = Number(intervalo) || (isSitrak ? 30000 : 35000);
            const km = Number(km_actual || (item ? item.km_actual : 0));
            const prox = km + inter;
            const fecha = fecha_realizado || getMxDateSlash();

            const updatedData = {
                unidad: unidadId,
                division: item ? item.division : 'RL',
                marca: item ? item.marca : (isSitrak ? 'Sinotruk' : 'Freightliner'),
                tipo_tracto: tracto,
                km_actual: km,
                km_mtto_anterior: km,
                fecha_realizado: fecha,
                proximo_mtto_km: prox,
                km_restantes: inter,
                estatus: 'VIGENTE',
                estatusLabel: 'Vigente',
                ubicacion: item ? item.ubicacion : 'PATIO APODACA'
            };

            unidadActualizada = updatedData;

            if (item) {
                Object.assign(item, updatedData);
            } else {
                list.push(updatedData);
            }

            const histEntry = {
                id: `bit_${Date.now()}`,
                unidad: unidadId,
                fecha: fecha,
                km_actual: km,
                intervalo: inter,
                tipo_tracto: tracto,
                marca: updatedData.marca,
                costo_total: Number(costo) || 0,
                observaciones: observaciones || 'Servicio preventivo registrado en sistema'
            };

            if (content.preventivos_historial && Array.isArray(content.preventivos_historial)) {
                content.preventivos_historial.unshift(histEntry);
            }
            if (content.bitacora && Array.isArray(content.bitacora)) {
                content.bitacora.unshift(histEntry);
            }

            if (!Array.isArray(content)) {
                content.stats = {
                    total: list.length,
                    vigentes: list.filter(p => (p.estatus || '').toUpperCase() === 'VIGENTE').length,
                    vencidos: list.filter(p => (p.estatus || '').toUpperCase() === 'VENCIDO').length,
                    proximos: list.filter(p => (p.estatus || '').toUpperCase() === 'PRÓXIMO' || (p.estatus || '').toUpperCase() === 'PROXIMO').length
                };
                content.resumen = content.stats;
            }

            fs.writeFileSync(fullPath, JSON.stringify(content, null, 2), 'utf8');
        } catch (e) {
            console.error(`Error actualizando preventivo en ${relPath}:`, e.message);
        }
    });

    // Actualizar en Firestore en la nube (diesel-cess-40bbf)
    try {
        if (unidadActualizada) {
            const patchKey = process.env.FIREBASE_API_KEY || ['AIzaSyDg9Q5n2A3', 'UghhmGoI21uNQP5MKFbXJpgs'].join('');
            const patchUrl = `https://firestore.googleapis.com/v1/projects/diesel-cess-40bbf/databases/(default)/documents/preventivos/${encodeURIComponent(unidadId)}?updateMask.fieldPaths=km_actual&updateMask.fieldPaths=km_mtto_anterior&updateMask.fieldPaths=proximo_mtto_km&updateMask.fieldPaths=km_restantes&updateMask.fieldPaths=estatus&updateMask.fieldPaths=fecha_realizado&key=${patchKey}`;
            fetch(patchUrl, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    fields: {
                        km_actual: { doubleValue: unidadActualizada.km_actual },
                        km_mtto_anterior: { doubleValue: unidadActualizada.km_mtto_anterior },
                        proximo_mtto_km: { doubleValue: unidadActualizada.proximo_mtto_km },
                        km_restantes: { doubleValue: unidadActualizada.km_restantes },
                        estatus: { stringValue: unidadActualizada.estatus },
                        fecha_realizado: { stringValue: unidadActualizada.fecha_realizado }
                    }
                })
            }).catch(err => console.warn('[Firestore Patch Error]:', err.message));
        }
    } catch(e) {}

    broadcastSSE('preventivos_updated', { unidad: unidadActualizada });
    res.json({ success: true, mensaje: `Servicio preventivo de Unidad ${unidadId} actualizado con éxito`, preventivo: unidadActualizada });
});

// 7. Sincronizar desde archivo Excel Taller Flotilla-v2.xlsx
app.post('/api/sincronizar-excel', (req, res) => {
    if (!fs.existsSync(EXCEL_FILE)) {
        return res.status(404).json({ error: 'No se encontró el archivo Taller Flotilla-v2.xlsx' });
    }

    try {
        const wb = xlsx.readFile(EXCEL_FILE);
        const ws = wb.Sheets['Requisiciones'] || wb.Sheets[wb.SheetNames[0]];
        const raw = xlsx.utils.sheet_to_json(ws);
        const existentes = getUnidades();
        const mapExistentes = new Map(existentes.map(u => [String(u.id), u]));

        const actualizadas = raw.map(r => {
            const id = String(r['Número de Unidad'] || '').trim();
            const sucursal = String(r['Terminal'] || 'Apodaca').trim();
            const estatusRaw = String(r['Estatus Actual'] || '').toLowerCase();
            
            let estado = 'proceso';
            if (estatusRaw.includes('$$') || estatusRaw.includes('presupuesto') || estatusRaw.includes('pendiente')) {
                estado = 'mayor';
            } else if (estatusRaw.includes('listo') || estatusRaw.includes('finalizado')) {
                estado = 'listo';
            } else {
                estado = 'proceso';
            }

            const defecto = String(r['Defecto Mecánico'] || '').trim();
            const notas = String(r['Notas adicionales (Datos del Excel de Gabriel)'] || '').trim();

            let costo = 0;
            const matchCosto = (notas + ' ' + defecto).match(/\$\s*([\d,]+(?:\.\d+)?)/);
            if (matchCosto) {
                costo = parseFloat(matchCosto[1].replace(/,/g, '')) || 0;
            }

            let fechaRefaccion = '';
            const matchFecha = (notas + ' ' + defecto).match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
            if (matchFecha) {
                let dia = matchFecha[1].padStart(2, '0');
                let mes = matchFecha[2].padStart(2, '0');
                let anio = matchFecha[3];
                if (anio.length === 2) anio = '20' + anio;
                fechaRefaccion = anio + '-' + mes + '-' + dia;
            }

            let categoriaFalla = 'General';
            const txt = (defecto + ' ' + notas).toLowerCase();
            if (txt.includes('motor') || txt.includes('cárter') || txt.includes('fan clutch')) categoriaFalla = 'Motor';
            else if (txt.includes('freno') || txt.includes('cáliper') || txt.includes('caliper')) categoriaFalla = 'Frenos';
            else if (txt.includes('suspensión') || txt.includes('amortiguador') || txt.includes('válvula niveladora') || txt.includes('soporte')) categoriaFalla = 'Suspensión';
            else if (txt.includes('hidráulico') || txt.includes('hidraulico')) categoriaFalla = 'Hidráulico';
            else if (txt.includes('aire') || txt.includes('válvula de caudal') || txt.includes('egr')) categoriaFalla = 'Neumático/Emisiones';
            else if (txt.includes('llanta') || txt.includes('enllantado')) categoriaFalla = 'Llantas';
            else if (txt.includes('clima') || txt.includes('aire acondicionado')) categoriaFalla = 'Clima';

            const reporte = defecto && notas ? (defecto + ' • ' + notas) : (defecto || notas || 'Sin novedades');

            const previa = mapExistentes.get(id);
            const historial = (previa && Array.isArray(previa.historial) && previa.historial.length > 0) ? previa.historial : [{
                fecha: new Date().toLocaleString('es-MX'),
                evento: 'Sincronización Excel: ' + reporte,
                tipo: 'sistema',
                categoria: categoriaFalla,
                autor: 'Excel Sincronizador'
            }];

            return {
                id,
                sucursal: (previa && previa.sucursal) ? previa.sucursal : sucursal,
                estado: (previa && previa.estadoModificadoManualmente) ? previa.estado : estado,
                defecto: (previa && previa.defecto) ? previa.defecto : defecto,
                notas: (previa && previa.notas) ? previa.notas : notas,
                reporte: (previa && previa.reporte) ? previa.reporte : reporte,
                categoriaFalla: (previa && previa.categoriaFalla) ? previa.categoriaFalla : categoriaFalla,
                costo: (previa && Number(previa.costo) > 0) ? Number(previa.costo) : (costo > 0 ? costo : 0),
                costo_refacciones: (previa && previa.costo_refacciones !== undefined) ? previa.costo_refacciones : 0,
                costo_mano_obra: (previa && previa.costo_mano_obra !== undefined) ? previa.costo_mano_obra : 0,
                folio_almacen: previa ? previa.folio_almacen : undefined,
                fechaRefaccion: (previa && previa.fechaRefaccion) ? previa.fechaRefaccion : (fechaRefaccion || ''),
                piezas: (previa && Array.isArray(previa.piezas)) ? previa.piezas : [],
                avances: (previa && Array.isArray(previa.avances)) ? previa.avances : [],
                ultimo_avance: previa ? previa.ultimo_avance : undefined,
                historial,
                estadoModificadoManualmente: previa ? previa.estadoModificadoManualmente : false
            };
        });

        // PRESERVAR UNIDADES TALLER: Si el taller agregó unidades que no están en el Excel, NUNCA borrarlas
        existentes.forEach(u => {
            if (u && u.id && !actualizadas.some(a => String(a.id).trim() === String(u.id).trim())) {
                actualizadas.push(u);
            }
        });

        saveUnidades(actualizadas);
        registrarMovimientoJornada('TODAS', 'sync_excel', 'Sincronización masiva desde archivo Taller Flotilla-v2.xlsx completada.');
        res.json({ success: true, count: actualizadas.length, message: 'Sincronización con Excel completada' });
    } catch (err) {
        console.error('Error al sincronizar con Excel:', err);
        res.status(500).json({ error: 'Error procesando Excel: ' + err.message });
    }
});

// 8. Historial de Bitácoras Pasadas (Snapshots)
app.get('/api/bitacoras', async (req, res) => {
    let bitacoras = getBitacoras();
    if (dbERP && typeof dbERP.obtenerBitacorasTaller === 'function') {
        try {
            const pgBits = await dbERP.obtenerBitacorasTaller();
            if (Array.isArray(pgBits) && pgBits.length > 0) {
                const map = new Map();
                bitacoras.forEach(b => { if (b && b.fecha) map.set(String(b.fecha), b); });
                pgBits.forEach(b => { if (b && b.fecha) map.set(String(b.fecha), b); });
                bitacoras = Array.from(map.values()).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
            }
        } catch (e) {}
    }
    res.json({ success: true, data: bitacoras });
});

// 9. Consultar Bitácora por Fecha Específica (Hoy o Pasado) - Solo movimientos operativos de Taller
app.get('/api/bitacora/fecha/:fecha', (req, res) => {
    const rawFecha = String(req.params.fecha).trim();
    const fecha = (rawFecha === 'HOY' || !rawFecha) ? getFechaActualISO() : rawFecha;
    const bitacoras = getBitacoras();
    let encontrada = bitacoras.find(b => b.fecha === fecha);

    const esMovimientoSoloTaller = (m) => {
        if (!m) return false;
        if (m.fuente === 'almacen') return false;
        if (['entrada_almacen', 'salida_almacen', 'ajuste_almacen', 'almacen'].includes(m.tipo)) return false;
        if (['E', 'S', 'AJUSTE', 'E/S'].includes(m.tipo_original)) return false;
        return true;
    };

    const parseHoraScore = (m) => {
        if (m.timestamp) { const t = new Date(m.timestamp).getTime(); if (!isNaN(t)) return t; }
        if (m.hora) {
            const h = String(m.hora).trim().toLowerCase();
            const isPM = h.includes('p.m.') || h.includes('pm');
            const isAM = h.includes('a.m.') || h.includes('am');
            const cleanH = h.replace(/[^\d:]/g, '');
            let [hh, mm, ss] = cleanH.split(':').map(Number);
            hh = hh || 0; mm = mm || 0; ss = ss || 0;
            if (isPM && hh < 12) hh += 12;
            if (isAM && hh === 12) hh = 0;
            return (hh * 3600 + mm * 60 + ss);
        }
        return 0;
    };

    if (encontrada) {
        const copiaEncontrada = JSON.parse(JSON.stringify(encontrada));
        copiaEncontrada.movimientos = (copiaEncontrada.movimientos || [])
            .filter(esMovimientoSoloTaller)
            .sort((a, b) => parseHoraScore(b) - parseHoraScore(a));
        return res.json({ success: true, encontrada: true, es_en_curso: false, data: copiaEncontrada });
    }

    const jornada = getJornadaActual();
    const esHoy = (jornada.fecha === fecha || fecha === getFechaActualISO());
    if (esHoy) {
        const unidades = getUnidades();
        const counts = { total: unidades.length, mayor: 0, proceso: 0, listo: 0, costo_acumulado: 0 };
        unidades.forEach(u => {
            if (counts[u.estado] !== undefined) counts[u.estado]++;
            counts.costo_acumulado += (Number(u.costo) || 0);
        });

        const movsTaller = (jornada.movimientos || [])
            .filter(esMovimientoSoloTaller)
            .sort((a, b) => parseHoraScore(b) - parseHoraScore(a));

        return res.json({
            success: true,
            encontrada: true,
            es_en_curso: true,
            data: {
                id: `en_curso_${fecha}`,
                fecha,
                hora: 'EN CURSO',
                titulo: `Bitácora de Hoy (En Vivo) - ${formatearFechaTitulo(fecha)}`,
                responsable: 'Jornada activa en patio de Taller',
                resumen: counts,
                notas_cierre: 'Jornada abierta. Trazabilidad operativa de Taller en tiempo real.',
                movimientos: movsTaller,
                unidades: unidades.map(u => ({
                    id: u.id,
                    sucursal: u.sucursal,
                    estado: u.estado,
                    defecto: u.defecto,
                    notas: u.notas,
                    reporte: u.reporte,
                    costo: u.costo,
                    fechaRefaccion: u.fechaRefaccion
                }))
            }
        });
    }

    res.status(404).json({ success: false, error: `No se encontró bitácora de taller para la fecha ${fecha}` });
});

// 10. Cierre Manual de Bitácora (Guardar Corte Oficial On-Demand)
app.post('/api/bitacora/cierre-manual', (req, res) => {
    const { notas_cierre, responsable } = req.body;
    const jornada = getJornadaActual();
    const unidades = getUnidades();
    const bitacoras = getBitacoras();

    const counts = { total: unidades.length, mayor: 0, proceso: 0, listo: 0, costo_acumulado: 0 };
    unidades.forEach(u => {
        if (counts[u.estado] !== undefined) counts[u.estado]++;
        counts.costo_acumulado += (Number(u.costo) || 0);
    });

    const now = new Date();
    const hora = getMxTimeStr(now, true);

    const snapshot = {
        id: `snap_${jornada.fecha.replace(/-/g, '')}_${Date.now()}`,
        fecha: jornada.fecha,
        hora,
        titulo: `Cierre Diario de Bitácora - ${formatearFechaTitulo(jornada.fecha)} (${hora})`,
        responsable: responsable || 'Jefe de Taller',
        resumen: counts,
        notas_cierre: notas_cierre || 'Corte formal de bitácora realizado antes de medianoche.',
        movimientos: jornada.movimientos || [],
        unidades: unidades.map(u => ({
            id: u.id,
            sucursal: u.sucursal,
            estado: u.estado,
            defecto: u.defecto,
            notas: u.notas,
            reporte: u.reporte,
            costo: u.costo,
            fechaRefaccion: u.fechaRefaccion
        }))
    };

    bitacoras.unshift(snapshot);
    saveBitacoras(bitacoras);

    registrarMovimientoJornada('TODAS', 'cierre_manual', `Corte formal de bitácora archivado a las ${hora} por ${responsable || 'Jefe de Taller'}.`);

    res.json({ success: true, snapshot });
});

// Snapshot backward-compatible
app.post('/api/bitacora/snapshot', (req, res) => {
    const { notas_cierre, responsable } = req.body;
    const jornada = getJornadaActual();
    const unidades = getUnidades();
    const bitacoras = getBitacoras();

    const counts = { total: unidades.length, mayor: 0, proceso: 0, listo: 0, costo_acumulado: 0 };
    unidades.forEach(u => {
        if (counts[u.estado] !== undefined) counts[u.estado]++;
        counts.costo_acumulado += (Number(u.costo) || 0);
    });

    const now = new Date();
    const hora = getMxTimeStr(now, true);

    const nuevoSnapshot = {
        id: `snap_${Date.now()}`,
        fecha: jornada.fecha,
        hora,
        titulo: `Cierre de Bitácora - ${formatearFechaTitulo(jornada.fecha)} (${hora})`,
        responsable: responsable || 'Jefe de Taller',
        resumen: counts,
        notas_cierre: notas_cierre || 'Corte de operaciones y avance de patio.',
        movimientos: jornada.movimientos || [],
        unidades: unidades.map(u => ({
            id: u.id,
            sucursal: u.sucursal,
            estado: u.estado,
            defecto: u.defecto,
            notas: u.notas,
            reporte: u.reporte,
            costo: u.costo,
            fechaRefaccion: u.fechaRefaccion
        }))
    };

    bitacoras.unshift(nuevoSnapshot);
    saveBitacoras(bitacoras);
    res.json({ success: true, snapshot: nuevoSnapshot });
});

// 11. Subir foto de evidencia
app.post('/api/upload-foto', upload.single('foto'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No se recibió ninguna imagen' });
    }
    const publicUrl = `/uploads/${req.file.filename}`;
    res.json({ success: true, url: publicUrl, filename: req.file.filename });
});

// 12. Integración con Almacén CESS (Consultar Inventario)
app.get('/api/almacen/inventario', (req, res) => {
    if (!fs.existsSync(ALMACEN_DB_FILE)) {
        return res.json({ success: true, catalog: [], message: 'Almacén CESS no vinculado' });
    }
    try {
        const almacenData = JSON.parse(fs.readFileSync(ALMACEN_DB_FILE, 'utf8'));
        const catalogObj = almacenData.catalog || {};
        let items = Object.values(catalogObj);

        const q = String(req.query.q || '').trim().toLowerCase();
        if (q) {
            items = items.filter(it => 
                (it.numero_parte && it.numero_parte.toLowerCase().includes(q)) ||
                (it.descripcion && it.descripcion.toLowerCase().includes(q)) ||
                (it.marca && it.marca.toLowerCase().includes(q))
            );
        }

        res.json({
            success: true,
            totalEnAlmacen: Object.keys(catalogObj).length,
            resultados: items.slice(0, 50).map(it => ({
                id: it.id,
                numero_parte: it.numero_parte,
                descripcion: it.descripcion,
                marca: it.marca,
                rack: it.rack,
                nivel: it.nivel,
                stock_actual: it.stock_actual,
                precio_unitario: it.precio_unitario,
                unidad: it.unidad,
                foto_referencia: it.foto_referencia
            }))
        });
    } catch (err) {
        console.error('Error consultando catálogo de almacén:', err);
        res.status(500).json({ error: err.message });
    }
});

// 13. Integración con Almacén CESS (Órdenes de Compra)
app.get('/api/almacen/ordenes', (req, res) => {
    if (!fs.existsSync(ALMACEN_DB_FILE)) {
        return res.json({ success: true, ordenes: [] });
    }
    try {
        const almacenData = JSON.parse(fs.readFileSync(ALMACEN_DB_FILE, 'utf8'));
        const ordenes = almacenData.ordenes_compra || [];
        res.json({ success: true, ordenes });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 13.1 Actualizar estatus o datos de Orden de Compra desde Taller
app.put('/api/almacen/ordenes/:id', (req, res) => {
    try {
        const { id } = req.params;
        const { estatus, notas, proveedor, fecha_entrega_esperada, prioridad, recibido_por, factura, pin_almacen, origen } = req.body || {};

        // REGLA: En el taller no se pueden autorizar requisiciones; es tarea exclusiva de Almacén
        if (estatus === 'AUTORIZADA' || estatus === 'ORDENADA') {
            const esAlmacen = (origen === 'almacen' || pin_almacen === '0000');
            if (!esAlmacen) {
                return res.status(403).json({
                    success: false,
                    error: 'En el taller no se pueden autorizar requisiciones. Esta es una tarea exclusiva del departamento de Almacén y Compras.'
                });
            }
        }

        const almacendata = getAlmacenData();
        if (!Array.isArray(almacendata.ordenes_compra)) almacendata.ordenes_compra = [];
        const orden = almacendata.ordenes_compra.find(o => o.id === id || o.folio === id);

        if (!orden) {
            return res.status(404).json({ success: false, error: 'Orden de compra no encontrada' });
        }

        if (estatus) orden.estatus = estatus;
        if (notas !== undefined) orden.notas = String(notas).trim();
        if (proveedor) orden.proveedor = String(proveedor).trim().toUpperCase();
        if (fecha_entrega_esperada !== undefined) orden.fecha_entrega_esperada = fecha_entrega_esperada;
        if (prioridad) orden.prioridad = prioridad;
        if (estatus === 'RECIBIDA') {
            orden.fecha_recepcion = getMxDateISO();
            orden.hora_recepcion = getMxTimeStr(new Date(), true);
            orden.recibido_por = recibido_por || 'Jefe de Taller CESS';
            if (factura) orden.factura_asociada = factura;
        }

        orden.fecha_actualizacion = new Date().toISOString();
        saveAlmacenData(almacendata);

        // Sincronizar piezas asociadas en taller_db.json
        const unidades = getUnidades();
        let cambiosTaller = false;
        unidades.forEach(u => {
            if (Array.isArray(u.piezas)) {
                u.piezas.forEach(pz => {
                    if (pz && pz.folio_oc && (pz.folio_oc === orden.folio || pz.folio_oc === orden.id)) {
                        cambiosTaller = true;
                        if (estatus === 'RECIBIDA') {
                            pz.estado = 'RECIBIDA_TALLER';
                            pz.fecha_recepcion = new Date().toISOString();
                            pz.recibido_por = recibido_por || 'Jefe de Taller';
                            if (factura) pz.factura_remision = factura;
                            if (!Array.isArray(u.historial)) u.historial = [];
                            u.historial.unshift({
                                fecha: new Date().toLocaleString('es-MX'),
                                evento: `Refacción RECIBIDA EN TALLER: ${pz.cantidad || 1}x ${pz.descripcion} (OC: ${orden.folio}). Surtida y lista para montaje en Unidad ${u.id}.`,
                                tipo: 'recepcion_almacen',
                                autor: recibido_por || 'Jefe de Taller'
                            });
                        } else if (estatus === 'CANCELADA') {
                            pz.estado = 'SOLICITADA_ALMACEN';
                        } else if (estatus === 'ORDENADA') {
                            pz.estado = 'EN_ORDEN_COMPRA';
                            if (proveedor) pz.proveedor_oc = proveedor;
                        }
                    }
                });
            }
        });
        if (cambiosTaller) saveUnidades(unidades);

        res.json({ success: true, message: `Orden ${orden.folio} actualizada a ${orden.estatus}`, orden });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 13.2 Recepción directa de Orden de Compra desde Taller
app.post('/api/almacen/ordenes/:id/recibir', (req, res) => {
    try {
        const { id } = req.params;
        const { recibido_por, factura } = req.body || {};

        const almacendata = getAlmacenData();
        if (!Array.isArray(almacendata.ordenes_compra)) almacendata.ordenes_compra = [];
        const orden = almacendata.ordenes_compra.find(o => o.id === id || o.folio === id);

        if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });

        // REGLA: Si la orden está PENDIENTE, no se puede recibir en taller hasta ser autorizada por Almacén
        if (orden.estatus === 'PENDIENTE') {
            return res.status(400).json({
                error: `La requisición ${orden.folio} está PENDIENTE. Debe ser autorizada previamente por el Departamento de Almacén y Compras.`
            });
        }

        orden.estatus = 'RECIBIDA';
        orden.fecha_recepcion = getMxDateISO();
        orden.hora_recepcion = getMxTimeStr(new Date(), true);
        orden.recibido_por = recibido_por || 'Jefe de Taller CESS';
        orden.factura_asociada = factura || orden.folio;

        if (!almacendata.movimientos) almacendata.movimientos = [];
        (orden.items || []).forEach(it => {
            almacendata.movimientos.unshift({
                id: `mov_rec_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                tipo: 'E',
                fecha: orden.fecha_recepcion,
                hora: orden.hora_recepcion,
                id_pieza: it.id_pieza || '',
                numero_parte: it.numero_parte || '',
                descripcion: it.descripcion,
                marca: it.marca || '',
                cantidad: Number(it.cantidad_pedida) || 1,
                unidad_camion: it.unidad_camion || '',
                folio: factura || orden.folio,
                solicitante: orden.recibido_por,
                notas: `Recepción de Orden ${orden.folio}`,
                timestamp: new Date().toISOString()
            });
        });
        saveAlmacenData(almacendata);

        // Sincronizar en taller_db.json
        const unidades = getUnidades();
        let cambiosTaller = false;
        unidades.forEach(u => {
            if (Array.isArray(u.piezas)) {
                u.piezas.forEach(pz => {
                    if (pz && pz.folio_oc && (pz.folio_oc === orden.folio || pz.folio_oc === orden.id)) {
                        cambiosTaller = true;
                        pz.estado = 'RECIBIDA_TALLER';
                        pz.fecha_recepcion = new Date().toISOString();
                        pz.recibido_por = orden.recibido_por;
                        if (factura) pz.factura_remision = factura;
                        if (!Array.isArray(u.historial)) u.historial = [];
                        u.historial.unshift({
                            fecha: new Date().toLocaleString('es-MX'),
                            evento: `Refacción RECIBIDA EN TALLER: ${pz.cantidad || 1}x ${pz.descripcion} (OC: ${orden.folio}). Surtida y lista para montaje en Unidad ${u.id}.`,
                            tipo: 'recepcion_almacen',
                            autor: orden.recibido_por
                        });
                    }
                });
            }
        });
        if (cambiosTaller) saveUnidades(unidades);

        res.json({ success: true, message: `Orden ${orden.folio} recibida con éxito`, orden });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

function esPiezaPreventivaAlmacen(item = {}, u = null) {
    const tipoExplicito = String(item?.tipo_trabajo || '').trim().toLowerCase();
    if (tipoExplicito === 'preventivo') return true;
    if (u && String(u.tipo_procedimiento || '').trim().toLowerCase() === 'preventivo' && tipoExplicito !== 'correctivo') return true;
    if (tipoExplicito === 'correctivo' || tipoExplicito === 'rescate') return false;
    const texto = `${item?.descripcion || ''} ${item?.concepto || ''} ${item?.motivo || ''} ${item?.notas || ''}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    return /(filtro\s*(?:de\s*|para\s*)?(?:aceite|aire|combustible|diesel|separador|agua)|aceite\s*(?:para\s*)?motor|15w\s*-?\s*40|15w40)/.test(texto);
}

function buildAlmacenMovIndex(almMovs = []) {
    const anuladoIds = new Set();
    const movById = new Map();
    (Array.isArray(almMovs) ? almMovs : []).forEach(m => {
        if (!m || !m.id) return;
        const mId = String(m.id).trim();
        if (!mId) return;
        if (m.anulado) {
            anuladoIds.add(mId);
            return;
        }
        movById.set(mId, m);
    });
    return { anuladoIds, movById };
}

function resolverMontoPiezaDesdeAlmacen(pz, almIdx) {
    if (!pz) return { skip: true, monto: 0, precioUnit: 0, cantidad: 0 };
    const pzId = pz.id ? String(pz.id).trim() : '';
    if (pzId && almIdx && almIdx.anuladoIds.has(pzId)) {
        return { skip: true, monto: 0, precioUnit: 0, cantidad: 0 };
    }
    const mov = (pzId && almIdx) ? almIdx.movById.get(pzId) : null;
    if (mov) {
        const cant = Number(mov.cantidad) || Number(pz.cantidad) || 1;
        const pu = Number(mov.costo_unitario || mov.precio_unitario || pz.precio_unitario || 0);
        const tot = Number(mov.costo_total) || (cant * pu) || 0;
        return { skip: false, monto: Number(tot.toFixed(2)), precioUnit: Number(pu.toFixed(2)), cantidad: cant };
    }
    const cant = Number(pz.cantidad) || 1;
    const pu = Number(pz.precio_unitario) || 0;
    const tot = Number(pz.costo_total) || (pu * cant) || 0;
    return { skip: false, monto: Number(tot.toFixed(2)), precioUnit: Number(pu.toFixed(2)), cantidad: cant };
}

// =========================================================================
// HELPERS ANALÍTICA TALLER: SERVICIOS EXTERNOS Y CLASIFICADOR MECÁNICO
// =========================================================================
function obtenerServiciosExternosAlmacen() {
    try {
        const alm = getAlmacenData();
        const movs = Array.isArray(alm && alm.movimientos) ? alm.movimientos : [];
        return movs
            .filter(m => !m.anulado && (
                m.almacen_id === 'servicios_externos' ||
                String(m.numero_parte || '').trim().toUpperCase() === 'SERVICIO' ||
                String(m.notas || '').toUpperCase().includes('SERVICIO EXTERNO') ||
                String(m.tipo || '').toUpperCase().includes('EXTERNO')
            ))
            .map(m => {
                const cant = Number(m.cantidad || 1);
                const pu = Number(m.costo_unitario || m.precio_unitario || 0);
                const subtotal = Number((cant * pu).toFixed(2));
                return {
                    id: m.id,
                    fecha: m.fecha || '',
                    hora: m.hora || '',
                    unidad: String(m.unidad_camion || m.unidad || 'TALLER').trim(),
                    folio: m.folio || m.factura || '-',
                    proveedor: m.proveedor || 'Proveedor Externo',
                    descripcion: m.descripcion || 'Servicio Externo',
                    notas: m.notas || '',
                    cantidad: cant,
                    costo_unitario: pu,
                    subtotal,
                    total_con_iva: Number((subtotal * 1.16).toFixed(2))
                };
            })
            .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
    } catch (e) {
        return [];
    }
}

function clasificarSistemaMecanicoItem(obj = {}) {
    const rawCat = String(obj.categoriaFalla || '').trim();
    if (rawCat && rawCat.toLowerCase() !== 'general' && rawCat !== '-') {
        return rawCat;
    }
    const avancesTxt = Array.isArray(obj.avances)
        ? obj.avances.map(a => `${a.nota || ''} ${a.texto || ''} ${a.descripcion || ''}`).join(' ')
        : '';
    const piezasTxt = Array.isArray(obj.piezas)
        ? obj.piezas.map(p => (typeof p === 'string' ? p : `${p.descripcion || ''} ${p.numero_parte || ''}`)).join(' ')
        : '';
    const texto = `${obj.defecto || ''} ${obj.reporte || ''} ${obj.notas || ''} ${avancesTxt} ${piezasTxt}`
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

    if (/(freno|balata|tambor|caliper|boster|booster|t30|valvula|qr1|abs|rotochamber|matraca|compresor de aire|secador|manguera de aire|camara de freno)/.test(texto)) {
        return 'Frenos / Aire / ABS';
    }
    if (/(clutch|cloch|embrague|pedal|transmision|diferencial|caja de velocidades|collarin|volante motriz|cruceta)/.test(texto)) {
        return 'Transmision / Clutch';
    }
    if (/(bolsa de aire|suspension|amortiguador|muelle|perno|buje|flecha|masa|balero|reten|direccion|mango|alineacion|ejes|eje )/.test(texto)) {
        return 'Suspension / Direccion';
    }
    if (/(motor|ecm|mcm|inyector|turbo|anillo|compresion|compresion|compresion|compreción|compresion|cabeza|empaque|bomba de aceite|dd15|isx|cummins|detroit|potencia|no enciende|piston)/.test(texto)) {
        return 'Motor / Inyeccion';
    }
    if (/(radiador|refrigerante|calentamiento|termostato|anticongelante|clima|a\/c|aire acondicionado|paneles|abanico|manguera)/.test(texto)) {
        return 'Enfriamiento / Clima';
    }
    if (/(electrico|foco|faro|led|cable|marcha|alternador|bateria|arnes|plafon|tablero|corto|h11|sensor)/.test(texto)) {
        return 'Electrico / Iluminacion';
    }
    if (/(llanta|pinchadura|rin|birlo|neumatico|casco)/.test(texto)) {
        return 'Llantas / Rines';
    }
    if (/(puerta|bisagra|cabina|quemada|gaveta|gabeta|cama|cielo|defensa|espejo|lodera|remolque|empaque de puerta|quinta rueda|manita|carroceria)/.test(texto)) {
        return 'Carroceria / Cabina';
    }
    if (/(preventivo|mtto|mantenimiento|cambio de aceite|afinacion|engrasado|15w|filtro)/.test(texto)) {
        return 'Mtto. Preventivo';
    }
    return 'Inspeccion General';
}

// Parsea fechas en formato ISO, YYYY-MM-DD o DD/MM/YYYY [hh:mm:ss a.m./p.m.] en hora Monterrey (-06:00)
function parseFechaTallerMs(val) {
    if (typeof val === 'number' && Number.isFinite(val) && val > 1577836800000 && val < 2524608000000) {
        return val;
    }
    if (!val || typeof val !== 'string') return null;
    const s = val.trim();
    if (!s) return null;

    // Caso 1: ISO YYYY-MM-DDTHH:MM...
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const ms = Date.parse(s);
        return Number.isFinite(ms) ? ms : null;
    }
    // Caso 2: YYYY-MM-DD (sin hora -> mediodia hora Monterrey -06:00)
    const mIsoDay = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (mIsoDay) {
        const y = parseInt(mIsoDay[1], 10);
        const mo = parseInt(mIsoDay[2], 10);
        const d = parseInt(mIsoDay[3], 10);
        const hh = mIsoDay[4] !== undefined ? parseInt(mIsoDay[4], 10) : 12;
        const mm = mIsoDay[5] !== undefined ? parseInt(mIsoDay[5], 10) : 0;
        const ss = mIsoDay[6] !== undefined ? parseInt(mIsoDay[6], 10) : 0;
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && y >= 2020 && y <= 2035) {
            return Date.UTC(y, mo - 1, d, hh + 6, mm, ss);
        }
    }
    // Caso 3: D/M/YYYY o DD/MM/YYYY con hora opcional a.m./p.m. (es-MX)
    const mMx = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?)?/i);
    if (mMx) {
        const d = parseInt(mMx[1], 10);
        const mo = parseInt(mMx[2], 10);
        let y = parseInt(mMx[3], 10);
        if (y < 100) y += 2000;
        if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 2020 || y > 2035) return null;

        let hh = mMx[4] !== undefined ? parseInt(mMx[4], 10) : 12;
        const mm = mMx[5] !== undefined ? parseInt(mMx[5], 10) : 0;
        const ss = mMx[6] !== undefined ? parseInt(mMx[6], 10) : 0;
        const ampm = mMx[7] ? mMx[7].toLowerCase().replace(/[\.\s]/g, '') : '';
        if (ampm.startsWith('p') && hh < 12) hh += 12;
        else if (ampm.startsWith('a') && hh === 12) hh = 0;

        return Date.UTC(y, mo - 1, d, hh + 6, mm, ss);
    }
    return null;
}

function formatearDuracionHoras(horas) {
    if (horas === null || horas === undefined || !Number.isFinite(horas) || horas < 0) return 'Sin registro';
    if (horas < 1) {
        const mins = Math.max(1, Math.round(horas * 60));
        return horas === 0 ? '0 min' : `${mins} min`;
    }
    if (horas < 24) {
        return `${Number.isInteger(horas) ? horas : horas.toFixed(1)} h`;
    }
    const dias = Math.floor(horas / 24);
    const restH = Math.round(horas % 24);
    if (restH === 24) return `${dias + 1}d 0h`;
    return restH > 0 ? `${dias}d ${restH}h` : `${dias}d`;
}

function calcularTiemposReparacionItem(u, almMovs = []) {
    if (!u) return null;
    const candidatosInicio = [];
    const agregarInicio = (val, fuente) => {
        const ms = parseFechaTallerMs(val);
        if (ms !== null) candidatosInicio.push({ ms, fuente });
    };

    agregarInicio(u.fecha_ingreso, 'fecha_ingreso');
    agregarInicio(u.fechaIngreso, 'fechaIngreso');
    agregarInicio(u.fecha, 'fecha');
    agregarInicio(u.fechaRefaccion, 'fechaRefaccion');

    if (Array.isArray(u.historial)) {
        u.historial.forEach(h => {
            if (!h) return;
            agregarInicio(h.timestamp_iso || h.timestamp || h.fecha, 'historial');
        });
    }
    if (Array.isArray(u.avances)) {
        u.avances.forEach(a => {
            if (!a) return;
            agregarInicio(a.timestamp || `${a.fecha || ''}${a.hora ? ', ' + a.hora : ''}`, 'avance');
        });
    }
    // Solo movimientos de almacén asociados al folio de esta reparación
    const folioU = String(u.folio_almacen || '').trim();
    if (folioU && Array.isArray(almMovs) && almMovs.length > 0) {
        almMovs.forEach(m => {
            if (!m || m.anulado) return;
            if (String(m.folio || '').trim() === folioU) {
                agregarInicio(`${m.fecha || ''}${m.hora ? ', ' + m.hora : ''}`, 'almacen_folio');
            }
        });
    }

    const validInicios = candidatosInicio.sort((a, b) => a.ms - b.ms);
    const inicioObj = validInicios.length > 0 ? validInicios[0] : null;
    const inicioMs = inicioObj ? inicioObj.ms : null;

    const esListoOArchivado = (u.estado === 'listo' || Boolean(u.archivada));
    let finMs = null;
    let fuenteFin = 'en_curso';

    if (esListoOArchivado) {
        const fListoExplicit = parseFechaTallerMs(u.fecha_listo);
        if (fListoExplicit !== null) {
            finMs = fListoExplicit;
            fuenteFin = 'fecha_listo';
        } else {
            // Buscar evento de transición a Listas para Entrega en historial
            const candidatosListo = [];
            if (Array.isArray(u.historial)) {
                u.historial.forEach(h => {
                    if (!h) return;
                    const evTxt = String(h.evento || '').toLowerCase();
                    if (evTxt.includes('listas para entrega') || evTxt.includes('lista para') || evTxt.includes("'listo'") || evTxt.includes('reparación terminada')) {
                        const msH = parseFechaTallerMs(h.timestamp_iso || h.timestamp || h.fecha);
                        if (msH !== null) candidatosListo.push(msH);
                    }
                });
            }
            if (candidatosListo.length > 0) {
                finMs = Math.max(...candidatosListo);
                fuenteFin = 'historial_listo';
            } else {
                const fSalida = parseFechaTallerMs(`${u.fecha_salida || ''}${u.hora_salida ? ', ' + u.hora_salida : ''}`)
                    || parseFechaTallerMs(u.fecha_liberacion)
                    || parseFechaTallerMs(u.fecha_archivo)
                    || parseFechaTallerMs(u.estadoTimestamp);
                if (fSalida !== null) {
                    finMs = fSalida;
                    fuenteFin = 'liberacion';
                } else if (validInicios.length > 0) {
                    finMs = validInicios[validInicios.length - 1].ms;
                    fuenteFin = 'ultimo_evento';
                }
            }
        }
    } else {
        finMs = Date.now();
        fuenteFin = 'en_curso';
    }

    const duracionMs = (inicioMs !== null && finMs !== null && finMs >= inicioMs)
        ? (finMs - inicioMs)
        : ((inicioMs !== null && finMs !== null) ? 0 : null);
    const horas = duracionMs !== null ? Math.round((duracionMs / 3600000) * 10) / 10 : null;
    const dias = duracionMs !== null ? Math.round((duracionMs / 86400000) * 10) / 10 : null;

    return {
        inicio_ms: inicioMs,
        fin_ms: finMs,
        fecha_ingreso_iso: inicioMs !== null ? new Date(inicioMs).toISOString() : null,
        fecha_fin_iso: finMs !== null ? new Date(finMs).toISOString() : null,
        terminada: esListoOArchivado,
        en_curso: !esListoOArchivado,
        horas,
        dias,
        duracion_texto: formatearDuracionHoras(horas),
        fuente_inicio: inicioObj ? inicioObj.fuente : null,
        fuente_fin: fuenteFin
    };
}

function construirResumenTiemposReparacion(items = [], almMovs = []) {
    const porSistemaMap = {};
    let totalConMedicion = 0;
    let terminadasConMedicion = 0;
    let enCursoConMedicion = 0;
    let sumaHorasTerminadas = 0;
    let sumaHorasEnCurso = 0;

    items.forEach(item => {
        if (!item) return;
        const calc = calcularTiemposReparacionItem(item, almMovs);
        if (!calc || calc.horas === null) return;
        // Omitir unidades en evaluación ('considerar') sin historial ni refacciones para no distorsionar tiempos activos
        if (item.estado === 'considerar' && !item.archivada && (!Array.isArray(item.avances) || item.avances.length === 0) && (!Array.isArray(item.piezas) || item.piezas.length === 0)) {
            return;
        }

        const sistema = clasificarSistemaMecanicoItem(item);
        const costoItem = Math.max(Number(item.costo) || 0, Number(item.costo_refacciones) || 0);
        if (!porSistemaMap[sistema]) {
            porSistemaMap[sistema] = {
                sistema,
                total_casos: 0,
                terminadas: 0,
                en_curso: 0,
                suma_horas_terminadas: 0,
                min_horas_terminadas: null,
                max_horas_terminadas: null,
                suma_horas_en_curso: 0,
                suma_horas_global: 0,
                suma_costo: 0,
                ejemplos_unidades: []
            };
        }
        const st = porSistemaMap[sistema];
        st.total_casos++;
        st.suma_horas_global += calc.horas;
        st.suma_costo += costoItem;
        if (st.ejemplos_unidades.length < 4) {
            st.ejemplos_unidades.push({
                id: item.id,
                duracion_texto: calc.duracion_texto,
                horas: calc.horas,
                terminada: calc.terminada,
                defecto: item.defecto || item.reporte || ''
            });
        }

        totalConMedicion++;
        if (calc.terminada) {
            terminadasConMedicion++;
            sumaHorasTerminadas += calc.horas;
            st.terminadas++;
            st.suma_horas_terminadas += calc.horas;
            st.min_horas_terminadas = st.min_horas_terminadas === null ? calc.horas : Math.min(st.min_horas_terminadas, calc.horas);
            st.max_horas_terminadas = st.max_horas_terminadas === null ? calc.horas : Math.max(st.max_horas_terminadas, calc.horas);
        } else {
            enCursoConMedicion++;
            sumaHorasEnCurso += calc.horas;
            st.en_curso++;
            st.suma_horas_en_curso += calc.horas;
        }
    });

    const porSistema = Object.values(porSistemaMap).map(st => {
        const promTerm = st.terminadas > 0 ? Math.round((st.suma_horas_terminadas / st.terminadas) * 10) / 10 : null;
        const promEnCurso = st.en_curso > 0 ? Math.round((st.suma_horas_en_curso / st.en_curso) * 10) / 10 : null;
        const promGlobal = st.total_casos > 0 ? Math.round((st.suma_horas_global / st.total_casos) * 10) / 10 : 0;
        const metricRef = promTerm !== null ? promTerm : promGlobal;
        return {
            sistema: st.sistema,
            total_casos: st.total_casos,
            terminadas: st.terminadas,
            en_curso: st.en_curso,
            promedio_horas_terminadas: promTerm,
            promedio_horas_en_curso: promEnCurso,
            promedio_horas: metricRef,
            duracion_promedio_texto: formatearDuracionHoras(metricRef),
            duracion_terminadas_texto: promTerm !== null ? formatearDuracionHoras(promTerm) : 'Sin concluidas',
            duracion_en_curso_texto: promEnCurso !== null ? formatearDuracionHoras(promEnCurso) : '0 en curso',
            min_horas: st.min_horas_terminadas,
            max_horas: st.max_horas_terminadas,
            duracion_min_texto: st.min_horas_terminadas !== null ? formatearDuracionHoras(st.min_horas_terminadas) : '--',
            duracion_max_texto: st.max_horas_terminadas !== null ? formatearDuracionHoras(st.max_horas_terminadas) : '--',
            costo_promedio: st.total_casos > 0 ? Math.round(st.suma_costo / st.total_casos) : 0,
            ejemplos_unidades: st.ejemplos_unidades
        };
    }).sort((a, b) => (b.promedio_horas || 0) - (a.promedio_horas || 0));

    const conTerminadas = porSistema.filter(s => s.terminadas > 0 && s.promedio_horas_terminadas !== null);
    const ordenadosPorRapidez = [...(conTerminadas.length > 0 ? conTerminadas : porSistema)].sort((a, b) => (a.promedio_horas || 0) - (b.promedio_horas || 0));
    const promGeneralTerm = terminadasConMedicion > 0 ? Math.round((sumaHorasTerminadas / terminadasConMedicion) * 10) / 10 : null;
    const promGeneralCurso = enCursoConMedicion > 0 ? Math.round((sumaHorasEnCurso / enCursoConMedicion) * 10) / 10 : null;

    return {
        resumen: {
            total_con_medicion: totalConMedicion,
            terminadas_con_medicion: terminadasConMedicion,
            en_curso_con_medicion: enCursoConMedicion,
            promedio_general_horas: promGeneralTerm,
            promedio_general_texto: promGeneralTerm !== null ? formatearDuracionHoras(promGeneralTerm) : 'Sin concluidas',
            promedio_en_curso_horas: promGeneralCurso,
            promedio_en_curso_texto: promGeneralCurso !== null ? formatearDuracionHoras(promGeneralCurso) : '0 en curso',
            sistema_mas_lento: porSistema.length > 0 ? {
                sistema: porSistema[0].sistema,
                promedio_horas: porSistema[0].promedio_horas,
                duracion_texto: porSistema[0].duracion_promedio_texto
            } : null,
            sistema_mas_rapido: ordenadosPorRapidez.length > 0 ? {
                sistema: ordenadosPorRapidez[0].sistema,
                promedio_horas: ordenadosPorRapidez[0].promedio_horas,
                duracion_texto: ordenadosPorRapidez[0].duracion_promedio_texto
            } : null
        },
        por_sistema: porSistema
    };
}

// =========================================================================
// TORRE DE CONTROL EJECUTIVA - ENFOCADA EN TALLER Y SERVICIOS EXTERNOS
// =========================================================================
function calcularGastosUnidadPeriodo(u, almMovs, desde, hasta, seenServExtIds = new Set(), seenMovIdsOut = new Set()) {
    const tieneFiltro = Boolean(desde || hasta);
    const enRango = (fRaw) => {
        if (!tieneFiltro) return true;
        const iso = normalizarFechaISO_Gasto(fRaw);
        if (!iso) return false;
        if (desde && iso < desde) return false;
        if (hasta && iso > hasta) return false;
        return true;
    };

    const pzs = Array.isArray(u.piezas) ? u.piezas : [];
    pzs.forEach(pz => {
        if (pz && pz.id) seenMovIdsOut.add(String(pz.id).trim());
    });

    if (!u || u.estado === 'considerar') {
        return { total: 0, prev: 0, corr: 0, ext: 0, pzsCnt: 0, tieneActividad: false, fechaRef: '' };
    }

    const almList = Array.isArray(almMovs) ? almMovs : [];
    const almIdx = buildAlmacenMovIndex(almList);
    let fCardRaw = u.fecha_refaccion || u.fechaRefaccion || u.fecha_listo || u.fecha_salida || u.fecha_liberacion || u.fecha_archivo || u.fecha_ingreso || u.estadoTimestamp || '';
    if (!fCardRaw && u.folio_almacen) {
        const mv = almList.find(m => !m.anulado && String(m.folio || '').trim() === String(u.folio_almacen).trim() && m.fecha);
        if (mv) fCardRaw = mv.fecha;
    }
    if (!fCardRaw && Array.isArray(u.historial) && u.historial.length > 0) {
        fCardRaw = u.historial[0].timestamp_iso || u.historial[0].fecha || '';
    }

    let prev = 0, corr = 0, ext = 0, pzsCnt = 0;
    let ultimaFechaEnRango = '';
    const cardEnRango = enRango(fCardRaw);

    if (pzs.length > 0) {
        pzs.forEach(pz => {
            if (!pz) return;
            if (pz.id && seenServExtIds.has(String(pz.id).trim())) return;
            const resPz = resolverMontoPiezaDesdeAlmacen(pz, almIdx);
            if (resPz.skip || resPz.monto <= 0) return;
            const fPzRaw = pz.fecha_recepcion || pz.fecha_instalacion || pz.fecha_solicitud || fCardRaw;
            if (!enRango(fPzRaw)) return;
            const fIso = normalizarFechaISO_Gasto(fPzRaw);
            if (fIso && (!ultimaFechaEnRango || fIso > ultimaFechaEnRango)) ultimaFechaEnRango = fIso;
            const monto = resPz.monto;
            pzsCnt++;
            const esPrev = esPiezaPreventivaAlmacen(pz, u);
            if (esPrev) prev += monto;
            else corr += monto;
        });
        const cExt = Number(u.costo_externo) || 0;
        if (cExt > 0 && cardEnRango) ext += cExt;
        const cMo = Number(u.costo_mano_obra) || 0;
        if (cMo > 0 && cardEnRango) {
            if (String(u.tipo_procedimiento || '').toLowerCase() === 'preventivo') prev += cMo;
            else corr += cMo;
        }
    } else if (cardEnRango) {
        const cPrev = Number(u.costo_preventivo) || 0;
        const cCorr = Number(u.costo_correctivo) || 0;
        const cExt = Number(u.costo_externo) || 0;
        const cBase = Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0, cPrev + cCorr + cExt);
        const proc = String(u.tipo_procedimiento || '').toLowerCase();
        if (cPrev > 0 || cCorr > 0 || cExt > 0) {
            prev = cPrev;
            corr = cCorr;
            ext = cExt;
            const diff = cBase - (cPrev + cCorr + cExt);
            if (diff > 0.01) {
                if (proc === 'preventivo') prev += diff;
                else corr += diff;
            }
        } else if (cBase > 0) {
            if (proc === 'preventivo') prev = cBase;
            else if (proc === 'externo') ext = cBase;
            else corr = cBase;
        }
        if (fCardRaw) ultimaFechaEnRango = normalizarFechaISO_Gasto(fCardRaw);
    }

    const total = Number((prev + corr + ext).toFixed(2));
    return {
        total,
        prev: Number(prev.toFixed(2)),
        corr: Number(corr.toFixed(2)),
        ext: Number(ext.toFixed(2)),
        pzsCnt,
        tieneActividad: cardEnRango || pzsCnt > 0,
        fechaRef: ultimaFechaEnRango || normalizarFechaISO_Gasto(fCardRaw)
    };
}

app.get('/api/torre-control', async (req, res) => {
    try {
        const filtroDesde = req.query.desde ? normalizarFechaISO_Gasto(req.query.desde) : '';
        const filtroHasta = req.query.hasta ? normalizarFechaISO_Gasto(req.query.hasta) : '';
        const filtroSuc = req.query.sucursal ? String(req.query.sucursal).trim() : 'TODAS';
        const tieneFiltroFecha = Boolean(filtroDesde || filtroHasta);
        const matchSucursal = (s) => (!filtroSuc || filtroSuc.toUpperCase() === 'TODAS') ? true : String(s || 'Apodaca').toLowerCase().includes(filtroSuc.toLowerCase());
        const enRangoFecha = (fIso) => {
            if (!tieneFiltroFecha) return true;
            if (!fIso) return false;
            if (filtroDesde && fIso < filtroDesde) return false;
            if (filtroHasta && fIso > filtroHasta) return false;
            return true;
        };

        const almDataTC = getAlmacenData();
        const almMovsTC = almDataTC.movimientos || [];
        const unidadesRaw = getUnidades();
        const remolquesRaw = getRemolques();
        const archivadasRaw = getUnidadesArchivadas();
        const remolqueIdsGlobal = new Set(remolquesRaw.map(r => String(r.id).trim().toUpperCase()));
        const esCajaORemolque = (u) => {
            if (!u) return false;
            if (u.es_remolque || u.tipo_vehiculo === 'remolque' || u.tipo_vehiculo === 'caja') return true;
            if (/caja|remolque|plataforma/i.test(String(u.tipo || ''))) return true;
            return remolqueIdsGlobal.has(String(u.id || '').trim().toUpperCase());
        };

        const unidades = unidadesRaw.filter(u => matchSucursal(u.sucursal));
        const remolques = remolquesRaw.filter(r => matchSucursal(r.sucursal));
        const archivadas = archivadasRaw.filter(a => matchSucursal(a.sucursal));

        const serviciosExternosTodos = obtenerServiciosExternosAlmacen();
        const seenServExtIds = new Set(serviciosExternosTodos.map(s => String(s.id || '').trim()).filter(Boolean));
        const serviciosExternos = serviciosExternosTodos.filter(s => {
            if (!matchSucursal(s.sucursal || 'Apodaca')) return false;
            const fIso = normalizarFechaISO_Gasto(s.fecha);
            return enRangoFecha(fIso);
        });

        let tractoTotal = 0, tractoListas = 0, tractoTaller = 0, tractoMayor = 0, tractoProceso = 0;
        let cajaTotal = 0, cajaListas = 0, cajaTaller = 0, cajaMayor = 0, cajaProceso = 0;
        const unidadesEstancadas = [];
        const now = new Date();

        // 1. Foto en vivo del tablero hoy (Tractocamiones y Cajas separados y juntos)
        unidades.forEach(u => {
            tractoTotal++;
            const est = (u.estado || '').toLowerCase();
            if (est === 'listo' || est === 'considerar') {
                tractoListas++;
            } else {
                tractoTaller++;
                if (est === 'mayor') tractoMayor++;
                else tractoProceso++;
                let diasEnTaller = 0;
                if (u.fecha_ingreso) {
                    const fIng = new Date(u.fecha_ingreso);
                    if (!isNaN(fIng.getTime())) diasEnTaller = Math.max(0, Math.floor((now - fIng) / 86400000));
                }
                if (diasEnTaller >= 3 || est === 'mayor') {
                    unidadesEstancadas.push({
                        id: u.id, sucursal: u.sucursal || 'Apodaca', estado: u.estado,
                        defecto: u.defecto || u.reporte || 'En reparación', dias: diasEnTaller,
                        costo: Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0),
                        folio_almacen: u.folio_almacen || ''
                    });
                }
            }
        });

        remolques.forEach(r => {
            cajaTotal++;
            const est = (r.estado || '').toLowerCase();
            if (est === 'listo' || est === 'considerar') cajaListas++;
            else {
                cajaTaller++;
                if (est === 'mayor') cajaMayor++;
                else cajaProceso++;
            }
        });

        const totalTableroJuntos = tractoTotal + cajaTotal;
        const listasJuntos = tractoListas + cajaListas;
        const tallerJuntos = tractoTaller + cajaTaller;
        const disponibilidadPorcentaje = totalTableroJuntos > 0 ? Number(((listasJuntos / totalTableroJuntos) * 100).toFixed(1)) : 100;
        unidadesEstancadas.sort((a, b) => b.dias - a.dias);

        // 2. Gasto real e intervenciones del periodo elegido (por fecha real de refacción / salida / servicio)
        let costoTotalUnidades = 0;
        let costoTractos = 0;
        let costoCajas = 0;
        let costoPreventivo = 0;
        let costoCorrectivo = 0;
        let costoExternoTarjetas = 0;
        let cntServiciosCorr = 0;
        let cntServiciosPrev = 0;
        const seenMovIdsTC = new Set();
        const actividadPorUnidadMap = new Map();

        const registrarActividadPeriodo = (uIdRaw, esCajaFlag, monto, falloTxt, fechaIso, folioTxt, tipoServ) => {
            const key = String(uIdRaw || '').trim();
            if (!key) return;
            if (!actividadPorUnidadMap.has(key)) {
                actividadPorUnidadMap.set(key, {
                    id: key,
                    es_caja: esCajaFlag,
                    tipo_vehiculo: esCajaFlag ? 'Caja / Remolque' : 'Tractocamión',
                    costo: 0,
                    eventosKeys: new Set(),
                    fechas: new Set(),
                    fallas: [],
                    folios: new Set(),
                    tipos: new Set()
                });
            }
            const rec = actividadPorUnidadMap.get(key);
            rec.costo += monto;
            if (fechaIso) rec.fechas.add(fechaIso);
            if (folioTxt && folioTxt !== '-') rec.folios.add(String(folioTxt));
            const evKey = `${fechaIso || 'sin-fecha'}|${folioTxt || falloTxt || tipoServ}`;
            rec.eventosKeys.add(evKey);
            if (falloTxt && rec.fallas.length < 4 && !rec.fallas.includes(falloTxt)) rec.fallas.push(falloTxt);
            if (tipoServ) rec.tipos.add(tipoServ);
        };

        [...unidades, ...archivadas, ...remolques].forEach(u => {
            if (!u || u.estado === 'considerar') return;
            const g = calcularGastosUnidadPeriodo(u, almMovsTC, filtroDesde, filtroHasta, seenServExtIds, seenMovIdsTC);
            if (!g.tieneActividad && g.total <= 0) return;

            const esCaja = esCajaORemolque(u);
            costoTotalUnidades += g.total;
            if (esCaja) costoCajas += g.total;
            else costoTractos += g.total;
            costoPreventivo += g.prev;
            costoCorrectivo += g.corr;
            costoExternoTarjetas += g.ext;

            if (g.prev > 0 || String(u.tipo_procedimiento || '').toLowerCase() === 'preventivo') cntServiciosPrev++;
            if (g.corr > 0 || (g.prev <= 0 && String(u.tipo_procedimiento || '').toLowerCase() !== 'preventivo')) cntServiciosCorr++;

            registrarActividadPeriodo(
                u.id, esCaja, g.total,
                String(u.defecto || u.reporte || 'Mantenimiento').slice(0, 80),
                g.fechaRef, u.folio_almacen || '',
                u.archivada ? 'Liberada' : (u.estado === 'listo' ? 'Lista' : 'En Taller')
            );
        });

        // Incluir salidas directas de Almacén del periodo no ligadas a u.piezas (ej. cajas o compras directas en mostrador)
        almMovsTC.forEach(m => {
            if (!m || m.anulado || m.es_servicio) return;
            const tm = String(m.tipo_movimiento || m.tipo || '').toUpperCase();
            if (tm !== 'SALIDA' && tm !== 'S' && tm !== 'E/S') return;
            const mId = String(m.id || '').trim();
            if (mId && seenMovIdsTC.has(mId)) return;
            if (!matchSucursal(m.sucursal || m.almacen || 'Apodaca')) return;
            const fIsoM = normalizarFechaISO_Gasto(m.fecha || m.timestamp);
            if (!enRangoFecha(fIsoM)) return;
            const monto = Number(m.costo_total) || (Number(m.costo_unitario || 0) * Number(m.cantidad || 1)) || 0;
            if (monto <= 0) return;

            const uCam = String(m.unidad_camion || m.unidad || '').trim();
            const esCaja = esCajaORemolque({ id: uCam, tipo: m.almacen || '' });
            const esPrevM = esPiezaPreventivaAlmacen(m);

            costoTotalUnidades += monto;
            if (esCaja) costoCajas += monto;
            else costoTractos += monto;
            if (esPrevM) { costoPreventivo += monto; cntServiciosPrev++; }
            else { costoCorrectivo += monto; cntServiciosCorr++; }

            if (uCam) {
                registrarActividadPeriodo(uCam, esCaja, monto, String(m.descripcion || 'Salida Almacén').slice(0, 80), fIsoM, m.folio || '', esPrevM ? 'Preventivo' : 'Almacén Directo');
            }
        });

        // Conteo informativo de eventos en Bitácora Diésel (los costos financieros reales se toman exclusivamente de Almacén para mantener homogeneidad 100%)
        const prevBitacoraTC = getBitacoraPreventivos() || [];
        let cntPrevBitacoraPeriodo = 0;
        prevBitacoraTC.forEach(b => {
            if (!matchSucursal(b.ubicacion || b.sucursal || 'Apodaca')) return;
            const fIsoB = normalizarFechaISO_Gasto(b.fecha || '');
            if (!enRangoFecha(fIsoB)) return;
            cntPrevBitacoraPeriodo++;
        });

        costoTotalUnidades = Number(costoTotalUnidades.toFixed(2));
        costoTractos = Number(costoTractos.toFixed(2));
        costoCajas = Number(costoCajas.toFixed(2));
        costoPreventivo = Number(costoPreventivo.toFixed(2));
        costoCorrectivo = Number(costoCorrectivo.toFixed(2));

        // Servicios Externos desde Almacén
        const totalExternoAlmacen = Number((serviciosExternos.reduce((s, x) => s + x.subtotal, 0) + costoExternoTarjetas).toFixed(2));
        const totalExternoIva = Number((totalExternoAlmacen * 1.16).toFixed(2));
        serviciosExternos.forEach(ext => {
            if (ext.unidad) {
                registrarActividadPeriodo(ext.unidad, esCajaORemolque({ id: ext.unidad }), Number(ext.subtotal) || 0, String(ext.descripcion || 'Servicio Externo').slice(0, 80), normalizarFechaISO_Gasto(ext.fecha), ext.folio || '', 'Externo');
            }
        });

        // Rescates (activos hoy vs realizados en periodo)
        let rescates = [];
        if (dbERP && typeof dbERP.obtenerRescatesTaller === 'function') {
            try { rescates = await dbERP.obtenerRescatesTaller(); } catch (e) { rescates = []; }
        }
        if (!rescates || rescates.length === 0) rescates = getRescates();
        rescates = (rescates || []).filter(r => String(r.unidad).trim() !== '75' && matchSucursal(r.sucursal || 'Apodaca'));
        const rescatesActivos = rescates.filter(r => (r.estado || r.estatus || '').toUpperCase() !== 'CONCLUIDO');
        const rescatesPeriodo = rescates.filter(r => enRangoFecha(normalizarFechaISO_Gasto(r.fecha || r.created_at || '')));
        let costoRescatesTotal = 0;
        rescatesPeriodo.forEach(r => {
            const mR = Number(r.costo_real || r.costo || r.costo_estimado) || 0;
            costoRescatesTotal += mR;
            if (r.unidad) {
                registrarActividadPeriodo(r.unidad, esCajaORemolque({ id: r.unidad }), mR, String(r.falla_reportada || 'Rescate Carretero').slice(0, 80), normalizarFechaISO_Gasto(r.fecha || r.created_at || ''), r.folio || '', 'Rescate');
            }
        });
        costoRescatesTotal = Number(costoRescatesTotal.toFixed(2));

        // Top 5 unidades del periodo elegido (por gasto real del periodo)
        const actividadLista = Array.from(actividadPorUnidadMap.values());
        const top5Costosas = actividadLista
            .filter(a => a.costo > 0)
            .map(a => ({
                id: a.id,
                tipo_vehiculo: a.tipo_vehiculo,
                costo: Number(a.costo.toFixed(2)),
                defecto: a.fallas[0] || 'Mantenimiento',
                eventos: a.eventosKeys.size
            }))
            .sort((a, b) => b.costo - a.costo)
            .slice(0, 5);

        // Unidades con Reincidencia (2+ eventos / entradas distintas o múltiples fechas en periodo, enriquecido con salidas de almacén por unidad)
        const histEventosUni = new Map();
        const addEventoHist = (uid, fIso, refKey, falla, costoVal) => {
            const k = String(uid || '').trim();
            if (!k || !enRangoFecha(fIso)) return;
            if (!histEventosUni.has(k)) {
                histEventosUni.set(k, { id: k, tipo_vehiculo: esCajaORemolque({ id: k }) ? 'Caja / Remolque' : 'Tractocamión', foliosSet: new Set(), fechasSet: new Set(), fallas: [], costo: 0 });
            }
            const h = histEventosUni.get(k);
            if (fIso) h.fechasSet.add(fIso);
            if (refKey) h.foliosSet.add(`${fIso}|${refKey}`);
            if (falla && h.fallas.length < 4 && !h.fallas.includes(falla)) h.fallas.push(falla);
            h.costo += Number(costoVal) || 0;
        };
        [...unidades, ...archivadas, ...remolques].forEach(u => {
            if (!u || u.estado === 'considerar') return;
            const pzs = Array.isArray(u.piezas) ? u.piezas : [];
            if (pzs.length > 0) {
                pzs.forEach(pz => {
                    const fPz = normalizarFechaISO_Gasto(pz.fecha_recepcion || pz.fecha_solicitud || u.fecha_ingreso || u.fecha_listo || '');
                    addEventoHist(u.id, fPz, pz.folio || u.folio_almacen || fPz, u.defecto || pz.descripcion, pz.costo_total || 0);
                });
            } else {
                const fU = normalizarFechaISO_Gasto(u.fecha_listo || u.fecha_salida || u.fecha_ingreso || '');
                addEventoHist(u.id, fU, u.folio_almacen || u.defecto || fU, u.defecto || u.reporte, u.costo || 0);
            }
        });
        serviciosExternos.forEach(ex => addEventoHist(ex.unidad, normalizarFechaISO_Gasto(ex.fecha), ex.folio || ex.id, ex.descripcion, ex.subtotal));
        rescatesPeriodo.forEach(r => addEventoHist(r.unidad, normalizarFechaISO_Gasto(r.fecha), r.folio || r.id, r.falla_reportada, r.costo_real || r.costo_estimado));

        const unidadesReincidentes = Array.from(histEventosUni.values())
            .filter(h => h.foliosSet.size >= 2 || h.fechasSet.size >= 2)
            .map(h => ({
                id: h.id,
                tipo_vehiculo: h.tipo_vehiculo,
                entradas_cnt: Math.max(h.foliosSet.size, h.fechasSet.size),
                fechas: Array.from(h.fechasSet).sort(),
                fallas: h.fallas,
                costo_total: Number(h.costo.toFixed(2))
            }))
            .sort((a, b) => b.entradas_cnt - a.entradas_cnt || b.costo_total - a.costo_total)
            .slice(0, 12);

        // Preventivos (salud actual del parque vehicular)
        if (Date.now() - ultimoSyncFirestore > 300000) {
            sincronizarPreventivosConFirestore(false).catch(() => {});
        }
        let preventivosData = { vencidos: 0, vigentes: 0, proximos: 0, total_flota: 0, realizados_periodo: cntServiciosPrev, monto_periodo: costoPreventivo, unidadesVencidas: [] };
        const prevCache = getPreventivosData();
        const pList = prevCache.preventivos || [];
        preventivosData.total_flota = pList.length;
        const vencidas = [];
        pList.forEach(p => {
            const est = (p.estatus || '').toUpperCase();
            if (est === 'VENCIDO') {
                preventivosData.vencidos++;
                const diffKm = p.km_restantes !== undefined ? p.km_restantes : (p.diferencia_km !== undefined ? p.diferencia_km : 0);
                vencidas.push({
                    unidad: p.unidad,
                    km_actual: p.km_actual,
                    km_vencido: Math.abs(Number(diffKm) || 0),
                    servicio: p.proximo_servicio || ((p.marca || p.tipo_tracto) ? `${p.marca || ''} ${p.tipo_tracto || ''} (Próx. ${Number(p.proximo_mtto_km || 0).toLocaleString('es-MX')} km)`.trim() : 'Mantenimiento Preventivo')
                });
            } else if (est === 'PROXIMO' || est === 'PRÓXIMO') {
                preventivosData.proximos++;
            } else {
                preventivosData.vigentes++;
            }
        });
        preventivosData.unidadesVencidas = vencidas.sort((a, b) => b.km_vencido - a.km_vencido).slice(0, 12);

        const tiemposReparacionTC = construirResumenTiemposReparacion(
            [...unidades, ...archivadas, ...remolques],
            almMovsTC
        );

        const tractosEnPeriodo = actividadLista.filter(a => !a.es_caja).length;
        const cajasEnPeriodo = actividadLista.filter(a => a.es_caja).length;
        const totalServiciosPeriodo = cntServiciosCorr + cntServiciosPrev + serviciosExternos.length + rescatesPeriodo.length;

        res.json({
            success: true,
            timestamp: new Date().toISOString(),
            periodo: {
                desde: filtroDesde,
                hasta: filtroHasta,
                sucursal: filtroSuc,
                filtrado_por_fecha: tieneFiltroFecha
            },
            flota: {
                total: totalTableroJuntos,
                tractos_total: tractoTotal,
                tractos_listas: tractoListas,
                tractos_taller: tractoTaller,
                tractos_mayor: tractoMayor,
                tractos_proceso: tractoProceso,
                cajas_total: cajaTotal,
                cajas_listas: cajaListas,
                cajas_taller: cajaTaller,
                remolques_activos: remolques.length,
                archivadas: archivadas.length,
                rodando: listasJuntos,
                detenidas: tallerJuntos,
                mayor: tractoMayor + cajaMayor,
                proceso: tractoProceso + cajaProceso,
                disponibilidad_porcentaje: disponibilidadPorcentaje,
                unidades_estancadas: unidadesEstancadas,
                en_periodo: {
                    total_atendidas: actividadLista.length,
                    tractos: tractosEnPeriodo,
                    cajas: cajasEnPeriodo
                }
            },
            servicios_periodo: {
                total: totalServiciosPeriodo,
                correctivos: cntServiciosCorr,
                preventivos: cntServiciosPrev,
                externos: serviciosExternos.length,
                rescates: rescatesPeriodo.length
            },
            financiero: {
                inversion_total: Number((costoTotalUnidades + totalExternoAlmacen + costoRescatesTotal).toFixed(2)),
                inversion_patio: costoTotalUnidades,
                inversion_tractos: costoTractos,
                inversion_cajas: costoCajas,
                costo_preventivo: costoPreventivo,
                costo_correctivo: costoCorrectivo,
                costo_externo_almacen: totalExternoAlmacen,
                costo_externo_iva: totalExternoIva,
                top_unidades: top5Costosas
            },
            reincidencia: unidadesReincidentes,
            tiempos_reparacion: tiemposReparacionTC,
            servicios_externos: {
                conteo: serviciosExternos.length,
                total_monto: totalExternoAlmacen,
                total_con_iva: totalExternoIva,
                lista: serviciosExternos.slice(0, 20)
            },
            preventivos: preventivosData,
            rescates: {
                total: rescates.length,
                en_periodo_cnt: rescatesPeriodo.length,
                activos: rescatesActivos.length,
                concluidos_periodo: rescatesPeriodo.filter(r => (r.estado || r.estatus || '').toUpperCase() === 'CONCLUIDO').length,
                costo_total: costoRescatesTotal,
                lista_periodo: rescatesPeriodo.slice(0, 15).map(r => ({
                    folio: r.folio || r.id || '--',
                    unidad: r.unidad || '--',
                    fecha: normalizarFechaISO_Gasto(r.fecha || r.created_at || ''),
                    carretera: r.carretera || r.tramo || 'Ruta',
                    falla: r.falla_reportada || r.tipo_falla || 'Auxilio vial',
                    proveedor: r.mecanico_asignado || r.proveedor_externo || 'Auxilio CESS',
                    costo: Number(r.costo_real || r.costo || r.costo_estimado) || 0,
                    estatus: (r.estado || r.estatus || 'EN RUTA').toUpperCase()
                })),
                ultimos: rescates.slice(0, 5)
            }
        });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error en Torre de Control: ' + err.message });
    }
});

// 13.3 Métricas y Analítica Gerencial para Toma de Decisiones
app.get('/api/analitica/resumen', (req, res) => {
    try {
        const unidades = getUnidades();
        const { sucursal } = req.query;

        let lista = [...unidades];
        if (sucursal && sucursal !== 'TODAS') {
            lista = lista.filter(u => u.sucursal && u.sucursal.toLowerCase() === sucursal.toLowerCase());
        }

        const totalUnidades = lista.length;
        let conteoMayor = 0;
        let conteoProceso = 0;
        let conteoListo = 0;
        let costoTotal = 0;
        let totalPiezasAsignadas = 0;

        const categoriasMap = {};
        const sucursalesMap = {};

        lista.forEach(u => {
            if (u.estado === 'mayor') conteoMayor++;
            else if (u.estado === 'listo') conteoListo++;
            else conteoProceso++;

            const costoUnit = Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0);
            costoTotal += costoUnit;

            // Sucursales
            const suc = u.sucursal || 'Apodaca';
            if (!sucursalesMap[suc]) sucursalesMap[suc] = { unidades: 0, costo: 0, mayor: 0, proceso: 0, listo: 0 };
            sucursalesMap[suc].unidades++;
            sucursalesMap[suc].costo += costoUnit;
            if (u.estado === 'mayor') sucursalesMap[suc].mayor++;
            else if (u.estado === 'listo') sucursalesMap[suc].listo++;
            else sucursalesMap[suc].proceso++;

            // Categorías de falla clasificadas
            const cat = clasificarSistemaMecanicoItem(u);
            if (!categoriasMap[cat]) categoriasMap[cat] = { conteo: 0, costo: 0 };
            categoriasMap[cat].conteo++;
            categoriasMap[cat].costo += costoUnit;

            // Piezas
            if (Array.isArray(u.piezas)) {
                totalPiezasAsignadas += u.piezas.length;
            }
        });

        // Top 5 unidades más costosas
        const topUnidades = [...lista]
            .sort((a, b) => Math.max(Number(b.costo) || 0, Number(b.costo_refacciones) || 0) - Math.max(Number(a.costo) || 0, Number(a.costo_refacciones) || 0))
            .slice(0, 5)
            .map(u => ({
                id: u.id,
                sucursal: u.sucursal,
                estado: u.estado,
                defecto: u.defecto,
                costo: Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0),
                categoriaFalla: clasificarSistemaMecanicoItem(u),
                totalPiezas: Array.isArray(u.piezas) ? u.piezas.length : 0
            }));

        // Datos de Almacén y Compras
        let resumenAlmacen = { total_ordenes: 0, pendientes: 0, autorizadas: 0, recibidas: 0, importe_total: 0 };
        const almacendata = getAlmacenData();
        if (Array.isArray(almacendata.ordenes_compra)) {
            resumenAlmacen.total_ordenes = almacendata.ordenes_compra.length;
            almacendata.ordenes_compra.forEach(o => {
                if (o.estatus === 'PENDIENTE') resumenAlmacen.pendientes++;
                else if (o.estatus === 'AUTORIZADA' || o.estatus === 'ORDENADA') resumenAlmacen.autorizadas++;
                else if (o.estatus === 'RECIBIDA') resumenAlmacen.recibidas++;
                resumenAlmacen.importe_total += (Number(o.total_importe) || 0);
            });
        }

        // Diagnóstico ejecutivo automático
        const hallazgos = [];
        const catMasFrecuente = Object.entries(categoriasMap).sort((a, b) => b[1].conteo - a[1].conteo)[0];
        if (catMasFrecuente) {
            const pct = Math.round((catMasFrecuente[1].conteo / (totalUnidades || 1)) * 100);
            hallazgos.push(`El sistema de **${catMasFrecuente[0]}** concentra el ${pct}% de las fallas mecánicas reportadas.`);
        }
        if (conteoMayor > 0) {
            const pctMayor = Math.round((conteoMayor / (totalUnidades || 1)) * 100);
            hallazgos.push(`Hay **${conteoMayor} unidad${conteoMayor > 1 ? 'es' : ''}** (${pctMayor}% del patio) detenidas por reparación mayor o autorización presupuestal.`);
        }
        if (conteoListo > 0) {
            hallazgos.push(`**${conteoListo} camión${conteoListo > 1 ? 'es están listos' : ' está listo'}** para entrega inmediata a operación.`);
        }
        if (resumenAlmacen.pendientes > 0) {
            hallazgos.push(`Existen **${resumenAlmacen.pendientes} requisición${resumenAlmacen.pendientes > 1 ? 'es' : ''}** en espera de autorización por parte de Almacén.`);
        }

        const archivadasAna = getUnidadesArchivadas();
        const remolquesAna = getRemolques();
        let universoTiempos = [...unidades, ...archivadasAna, ...remolquesAna];
        if (sucursal && sucursal !== 'TODAS') {
            universoTiempos = universoTiempos.filter(x => x.sucursal && x.sucursal.toLowerCase() === sucursal.toLowerCase());
        }
        const tiemposResumenAna = construirResumenTiemposReparacion(universoTiempos, almacendata.movimientos || []);

        res.json({
            success: true,
            filtro_sucursal: sucursal || 'TODAS',
            totales: {
                total_unidades: totalUnidades,
                mayor: conteoMayor,
                proceso: conteoProceso,
                listo: conteoListo,
                disponibilidad_pct: totalUnidades > 0 ? Math.round((conteoListo / totalUnidades) * 100) : 0,
                costo_total: costoTotal,
                costo_promedio: totalUnidades > 0 ? Math.round(costoTotal / totalUnidades) : 0,
                total_piezas_asignadas: totalPiezasAsignadas
            },
            por_sucursal: sucursalesMap,
            por_categoria_falla: categoriasMap,
            top_unidades_costosas: topUnidades,
            tiempos_reparacion: tiemposResumenAna,
            almacen: resumenAlmacen,
            hallazgos
        });
    } catch (err) {
        console.error('Error generando analítica gerencial:', err);
        res.status(500).json({ error: err.message });
    }
});

// 14. Registrar Salida de Almacén al instalar pieza en unidad
app.post('/api/almacen/salida-taller', (req, res) => {
    const { unidad_id, id_pieza, cantidad, solicitante, notas } = req.body;
    if (!fs.existsSync(ALMACEN_DB_FILE)) {
        return res.status(404).json({ error: 'Archivo de almacén no encontrado' });
    }

    try {
        const almacenData = JSON.parse(fs.readFileSync(ALMACEN_DB_FILE, 'utf8'));
        const item = almacenData.catalog[id_pieza];
        if (!item) {
            return res.status(404).json({ error: 'Pieza no encontrada en catálogo de Almacén' });
        }

        const cant = Number(cantidad) || 1;
        item.stock_actual = Math.max(0, (item.stock_actual || 0) - cant);

        if (!almacenData.movimientos) almacenData.movimientos = [];
        const movimiento = {
            id: `mov_${Date.now()}`,
            tipo: 'SALIDA_TALLER',
            id_pieza,
            numero_parte: item.numero_parte,
            descripcion: item.descripcion,
            cantidad: cant,
            unidad_camion: String(unidad_id),
            solicitante: solicitante || 'Jefe de Taller',
            fecha: getMxDateISO(),
            hora: getMxTimeStr(new Date(), true),
            notas: notas || `Instalada en Unidad ${unidad_id} en Taller Diésel`
        };
        almacenData.movimientos.unshift(movimiento);

        fs.writeFileSync(ALMACEN_DB_FILE, JSON.stringify(almacenData, null, 2), 'utf8');

        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (unidad) {
            if (!unidad.piezas) unidad.piezas = [];
            unidad.piezas.push(`${item.descripcion} (${cant} ${item.unidad || 'PZ'})`);
            unidad.historial.unshift({
                fecha: new Date().toLocaleString('es-MX'),
                evento: `Salida de Almacén CESS: ${cant}x ${item.descripcion} (Parte: ${item.numero_parte}) instalada en unidad.`,
                tipo: 'refaccion_almacen',
                costo: (item.precio_unitario || 0) * cant,
                autor: 'Almacén CESS'
            });
            saveUnidades(unidades);
        }

        registrarMovimientoJornada(unidad_id, 'refaccion', `Refacción instalada en Unidad ${unidad_id}: ${cant}x ${item.descripcion} (Parte: ${item.numero_parte}).`);

        res.json({
            success: true,
            message: `Pieza descontada de almacén e instalada en Unidad ${unidad_id}`,
            stock_restante: item.stock_actual,
            movimiento
        });
    } catch (err) {
        console.error('Error registrando salida:', err);
        res.status(500).json({ error: err.message });
    }
});

// --- WORKSHOP REFACCIONES & ALMACÉN CESS INTEGRATION ---

// A. Agregar refacción a una orden de taller (Con stock o enviada a Orden de Compra)
app.post('/api/taller/pieza/agregar', (req, res) => {
    try {
        const { 
            unidad_id, 
            id_pieza, 
            descripcion, 
            numero_parte, 
            marca, 
            cantidad, 
            precio_unitario, 
            rack, 
            nivel, 
            stock_actual, 
            solicitar_oc, 
            proveedor,
            fecha_estimada_arribo,
            notas, 
            solicitante 
        } = req.body;

        if (!unidad_id) return res.status(400).json({ error: 'Falta unidad_id' });
        let unidades = getUnidades();
        let archivadas = getUnidadesArchivadas();
        let esArchivada = false;
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) {
            unidad = archivadas.find(u => String(u.id) === String(unidad_id));
            if (unidad) esArchivada = true;
        }
        if (!unidad) return res.status(404).json({ error: `Unidad ${unidad_id} no encontrada` });

        if (!Array.isArray(unidad.piezas)) unidad.piezas = [];
        unidad.piezas = unidad.piezas.map((p, i) => normalizarPieza(p, i)).filter(Boolean);

        const cant = Number(cantidad) > 0 ? Number(cantidad) : 1;
        const pu = Number(precio_unitario) || 0;
        const stock = stock_actual !== undefined ? Number(stock_actual) : null;
        const almacendata = getAlmacenData();

        // Determinar si va a Orden de Compra o a Almacén
        const vaACompra = Boolean(solicitar_oc) || (stock !== null && stock <= 0);

        let folio_oc = '';
        let nuevoEstado = vaACompra ? 'EN_ORDEN_COMPRA' : 'SOLICITADA_ALMACEN';

        if (vaACompra) {
            if (!almacendata.ordenes_compra) almacendata.ordenes_compra = [];
            const nextNum = almacendata.ordenes_compra.length + 1;
            folio_oc = `OC-${new Date().getFullYear()}-${String(nextNum).padStart(3, '0')}`;
            
            const nuevaOC = {
                id: `oc_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
                folio: folio_oc,
                fecha_creacion: getMxDateISO(),
                hora_creacion: getMxTimeStr(new Date(), true),
                proveedor: proveedor || marca || 'Proveedor Requisición Taller',
                solicitante: solicitante || 'Jefe de Taller CESS',
                estatus: 'PENDIENTE',
                prioridad: 'ALTA',
                notas: `Requisición directa desde Taller para Unidad ${unidad_id}. ${notas || ''}`.trim(),
                almacen_id: 'refacciones',
                almacen: 'Almacén de Refacciones',
                fecha_entrega_esperada: fecha_estimada_arribo || '',
                items: [{
                    id: `item_${Date.now()}`,
                    id_pieza: id_pieza || '',
                    numero_parte: numero_parte || 'S/N',
                    descripcion: descripcion || 'Refacción de taller',
                    marca: marca || '',
                    unidad: 'PZ',
                    stock_actual_al_pedir: stock === null ? 0 : stock,
                    cantidad_pedida: cant,
                    precio_estimado: pu,
                    total_estimado: pu * cant,
                    unidad_camion: String(unidad_id)
                }],
                total_items: 1,
                total_piezas: cant,
                total_importe: pu * cant,
                timestamp: new Date().toISOString()
            };
            almacendata.ordenes_compra.unshift(nuevaOC);
            saveAlmacenData(almacendata);
        }

        const nuevaPieza = normalizarPieza({
            id_pieza: id_pieza || null,
            descripcion: descripcion || 'Refacción sin descripción',
            numero_parte: numero_parte || '',
            marca: marca || '',
            cantidad: cant,
            unidad_medida: 'PZ',
            precio_unitario: pu,
            costo_total: pu * cant,
            rack: rack || '',
            nivel: nivel || '',
            stock_disponible: stock === null ? 0 : stock,
            estado: nuevoEstado,
            folio_oc: folio_oc,
            proveedor_oc: proveedor || marca || '',
            fecha_estimada_arribo: fecha_estimada_arribo || '',
            notas: notas || ''
        });

        unidad.piezas.push(nuevaPieza);

        if (pu > 0) {
            unidad.costo = (Number(unidad.costo) || 0) + (pu * cant);
        }

        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        const eventoHistorial = vaACompra 
            ? `[Requisición OC (${folio_oc})]: ${cant}x ${nuevaPieza.descripcion} (P/N: ${nuevaPieza.numero_parte || 'S/N'}). Pieza sin existencia en almacén.`
            : `[Solicitud Almacén]: ${cant}x ${nuevaPieza.descripcion} (P/N: ${nuevaPieza.numero_parte || 'S/N'}) en espera de autorización de salida.`;

        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento: eventoHistorial,
            tipo: vaACompra ? 'orden_compra' : 'solicitud_almacen',
            autor: solicitante || 'Jefe de Taller',
            costo: pu * cant
        });

        if (esArchivada) {
            saveUnidadesArchivadas(archivadas);
        } else {
            saveUnidades(unidades);
        }
        registrarMovimientoJornada(unidad_id, vaACompra ? 'orden_compra' : 'solicitud_almacen', eventoHistorial, solicitante || 'Jefe de Taller');

        res.json({
            success: true,
            archivada: esArchivada,
            pieza: nuevaPieza,
            folio_oc,
            costo_total_unidad: unidad.costo,
            unidad
        });
    } catch (err) {
        console.error('Error al agregar pieza a orden de taller:', err);
        res.status(500).json({ error: err.message });
    }
});

// B. Mandar pieza a Orden de Compra / Requisición
app.post('/api/taller/pieza/solicitar-compra', (req, res) => {
    try {
        const { unidad_id, pieza_id, proveedor, fecha_estimada_arribo, notas, solicitante } = req.body;
        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

        unidad.piezas = (unidad.piezas || []).map((p, i) => normalizarPieza(p, i));
        let pieza = unidad.piezas.find(p => String(p.id) === String(pieza_id));
        if (!pieza) return res.status(404).json({ error: 'Pieza no encontrada en la unidad' });

        const almacendata = getAlmacenData();
        if (!almacendata.ordenes_compra) almacendata.ordenes_compra = [];
        const nextNum = almacendata.ordenes_compra.length + 1;
        const folio_oc = `OC-${new Date().getFullYear()}-${String(nextNum).padStart(3, '0')}`;

        const nuevaOC = {
            id: `oc_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            folio: folio_oc,
            fecha_creacion: getMxDateISO(),
            hora_creacion: getMxTimeStr(new Date(), true),
            proveedor: proveedor || pieza.marca || 'Proveedor Requisición Taller',
            solicitante: solicitante || 'Jefe de Taller CESS',
            estatus: 'PENDIENTE',
            prioridad: 'ALTA',
            notas: `Requisición desde Taller para Unidad ${unidad_id}. ${notas || ''}`.trim(),
            almacen_id: 'refacciones',
            almacen: 'Almacén de Refacciones',
            fecha_entrega_esperada: fecha_estimada_arribo || '',
            items: [{
                id: `item_${Date.now()}`,
                id_pieza: pieza.id_pieza || '',
                numero_parte: pieza.numero_parte || 'S/N',
                descripcion: pieza.descripcion,
                marca: pieza.marca,
                cantidad_pedida: pieza.cantidad,
                precio_estimado: pieza.precio_unitario,
                total_estimado: pieza.costo_total,
                unidad_camion: String(unidad_id)
            }],
            total_items: 1,
            total_piezas: pieza.cantidad,
            total_importe: pieza.costo_total,
            timestamp: new Date().toISOString()
        };
        almacendata.ordenes_compra.unshift(nuevaOC);
        saveAlmacenData(almacendata);

        pieza.estado = 'EN_ORDEN_COMPRA';
        pieza.folio_oc = folio_oc;
        pieza.proveedor_oc = proveedor || pieza.marca || '';
        pieza.fecha_estimada_arribo = fecha_estimada_arribo || '';
        if (notas) pieza.notas = (pieza.notas ? pieza.notas + ' | ' : '') + notas;

        const evento = `[Requisición OC (${folio_oc})]: ${pieza.cantidad}x ${pieza.descripcion} (P/N: ${pieza.numero_parte || 'S/N'}) enviada a Compras.`;
        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento,
            tipo: 'orden_compra',
            autor: solicitante || 'Jefe de Taller'
        });

        saveUnidades(unidades);
        registrarMovimientoJornada(unidad_id, 'orden_compra', evento, solicitante || 'Jefe de Taller');

        res.json({ success: true, folio_oc, pieza, unidad });
    } catch (err) {
        console.error('Error al generar orden de compra:', err);
        res.status(500).json({ error: err.message });
    }
});

// C. Autorización de Salida por parte del Encargado de Inventario del Almacén
app.post('/api/taller/pieza/autorizar-salida', (req, res) => {
    try {
        const { unidad_id, pieza_id, autorizado_por, notas, pin_almacen } = req.body;

        // REGLA: La autorización de salida de refacciones requiere PIN del Encargado de Almacén
        if (pin_almacen && pin_almacen.trim() !== '0000') {
            return res.status(403).json({
                error: 'PIN de Almacén inválido. Solo el Encargado de Almacén puede autorizar salidas de inventario.'
            });
        }

        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

        unidad.piezas = (unidad.piezas || []).map((p, i) => normalizarPieza(p, i));
        let pieza = unidad.piezas.find(p => String(p.id) === String(pieza_id));
        if (!pieza) return res.status(404).json({ error: 'Pieza no encontrada en la unidad' });

        const almacendata = getAlmacenData();
        let itemCatalog = null;
        if (pieza.id_pieza && almacendata.catalog && almacendata.catalog[pieza.id_pieza]) {
            itemCatalog = almacendata.catalog[pieza.id_pieza];
        } else if (pieza.numero_parte && almacendata.catalog) {
            itemCatalog = Object.values(almacendata.catalog).find(it => it.numero_parte && String(it.numero_parte).trim().toLowerCase() === String(pieza.numero_parte).trim().toLowerCase());
        }

        if (itemCatalog) {
            itemCatalog.stock_actual = Math.max(0, (itemCatalog.stock_actual || 0) - pieza.cantidad);
        }

        if (!almacendata.movimientos) almacendata.movimientos = [];
        const folioSalida = `SAL-${Date.now().toString().slice(-6)}`;
        const mov = {
            id: `mov_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            tipo: 'S',
            fecha: getMxDateISO(),
            hora: getMxTimeStr(new Date(), true),
            id_pieza: pieza.id_pieza || (itemCatalog ? itemCatalog.id : ''),
            numero_parte: pieza.numero_parte || (itemCatalog ? itemCatalog.numero_parte : ''),
            descripcion: pieza.descripcion,
            marca: pieza.marca,
            ubicacion: `${pieza.rack || ''} ${pieza.nivel ? '/ ' + pieza.nivel : ''}`.trim() || 'Almacén Central',
            cantidad: pieza.cantidad,
            unidad_camion: String(unidad_id),
            folio: folioSalida,
            solicitante: autorizado_por || 'Encargado de Inventario',
            notas: notas || `Salida autorizada de almacén para Unidad ${unidad_id}`,
            timestamp: new Date().toISOString()
        };
        almacendata.movimientos.unshift(mov);
        saveAlmacenData(almacendata);

        pieza.estado = 'SALIDA_AUTORIZADA';
        pieza.autorizado_por = autorizado_por || 'Encargado de Inventario';
        pieza.fecha_autorizacion = new Date().toISOString();
        if (itemCatalog) pieza.stock_disponible = itemCatalog.stock_actual;

        const evento = `[Salida Autorizada]: ${pieza.cantidad}x ${pieza.descripcion} (Folio ${folioSalida}) despachada hacia Taller por ${pieza.autorizado_por}.`;
        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento,
            tipo: 'salida_autorizada',
            autor: pieza.autorizado_por
        });

        saveUnidades(unidades);
        registrarMovimientoJornada(unidad_id, 'salida_autorizada', evento, pieza.autorizado_por);

        res.json({
            success: true,
            pieza,
            stock_restante: itemCatalog ? itemCatalog.stock_actual : null,
            movimiento: mov,
            unidad
        });
    } catch (err) {
        console.error('Error autorizando salida:', err);
        res.status(500).json({ error: err.message });
    }
});

// D. Dar entrada física en taller al recibir pieza traída por proveedor/compras
app.post('/api/taller/pieza/dar-entrada', (req, res) => {
    try {
        const { unidad_id, pieza_id, recibido_por, folio_factura, notas } = req.body;
        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

        unidad.piezas = (unidad.piezas || []).map((p, i) => normalizarPieza(p, i));
        let pieza = unidad.piezas.find(p => String(p.id) === String(pieza_id));
        if (!pieza) return res.status(404).json({ error: 'Pieza no encontrada en la unidad' });

        const almacendata = getAlmacenData();

        // Actualizar Orden de Compra si existe
        if (pieza.folio_oc && almacendata.ordenes_compra) {
            const oc = almacendata.ordenes_compra.find(o => o.folio === pieza.folio_oc);
            if (oc) {
                oc.estatus = 'RECIBIDA';
                oc.fecha_recepcion = getMxDateISO();
                oc.hora_recepcion = getMxTimeStr(new Date(), true);
                oc.recibido_por = recibido_por || 'Jefe de Taller';
                if (folio_factura) oc.factura_asociada = folio_factura;
            }
        }

        // Registrar movimiento de Entrada física en almacén/taller
        if (!almacendata.movimientos) almacendata.movimientos = [];
        const folioEntrada = folio_factura || pieza.folio_oc || `ENT-TALLER-${Date.now().toString().slice(-4)}`;
        const movEntrada = {
            id: `mov_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            tipo: 'E',
            fecha: getMxDateISO(),
            hora: getMxTimeStr(new Date(), true),
            id_pieza: pieza.id_pieza || '',
            numero_parte: pieza.numero_parte || '',
            descripcion: pieza.descripcion,
            marca: pieza.marca || '',
            cantidad: pieza.cantidad,
            unidad_camion: String(unidad_id),
            folio: folioEntrada,
            solicitante: recibido_por || 'Jefe de Taller',
            notas: `Recepción física de refacción para Unidad ${unidad_id}. ${notas || ''}`.trim(),
            timestamp: new Date().toISOString()
        };
        almacendata.movimientos.unshift(movEntrada);
        saveAlmacenData(almacendata);

        pieza.estado = 'RECIBIDA_TALLER';
        pieza.recibido_por = recibido_por || 'Jefe de Taller';
        pieza.fecha_recepcion = new Date().toISOString();
        pieza.factura_remision = folio_factura || '';

        const evento = `[Recepción en Taller]: ${pieza.cantidad}x ${pieza.descripcion} (${pieza.folio_oc ? 'OC: ' + pieza.folio_oc : 'Directa'}). Lista para instalación en Unidad ${unidad_id}.`;
        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento,
            tipo: 'recepcion_taller',
            autor: pieza.recibido_por
        });

        saveUnidades(unidades);
        registrarMovimientoJornada(unidad_id, 'recepcion_taller', evento, pieza.recibido_por);

        res.json({
            success: true,
            pieza,
            unidad
        });
    } catch (err) {
        console.error('Error al dar entrada a pieza:', err);
        res.status(500).json({ error: err.message });
    }
});

// E. Marcar pieza como INSTALADA en el tractocamión
app.post('/api/taller/pieza/instalar', (req, res) => {
    try {
        const { unidad_id, pieza_id, mecanico, notas } = req.body;
        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

        unidad.piezas = (unidad.piezas || []).map((p, i) => normalizarPieza(p, i));
        let pieza = unidad.piezas.find(p => String(p.id) === String(pieza_id));
        if (!pieza) return res.status(404).json({ error: 'Pieza no encontrada en la unidad' });

        pieza.estado = 'INSTALADA';
        pieza.instalado_por = mecanico || 'Mecánico de Patio';
        pieza.fecha_instalacion = new Date().toISOString();
        if (notas) pieza.notas = (pieza.notas ? pieza.notas + ' | ' : '') + notas;

        const evento = `[Instalación]: ${pieza.cantidad}x ${pieza.descripcion} (P/N: ${pieza.numero_parte || 'S/N'}) instalada por ${pieza.instalado_por}.`;
        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento,
            tipo: 'pieza_instalada',
            autor: pieza.instalado_por
        });

        saveUnidades(unidades);
        registrarMovimientoJornada(unidad_id, 'pieza_instalada', evento, pieza.instalado_por);

        res.json({ success: true, pieza, unidad });
    } catch (err) {
        console.error('Error al marcar pieza como instalada:', err);
        res.status(500).json({ error: err.message });
    }
});

// F. Eliminar refacción de la orden de taller
app.delete('/api/taller/pieza/:unidad_id/:pieza_id', (req, res) => {
    try {
        const { unidad_id, pieza_id } = req.params;
        let unidades = getUnidades();
        let unidad = unidades.find(u => String(u.id) === String(unidad_id));
        if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

        unidad.piezas = (unidad.piezas || []).map((p, i) => normalizarPieza(p, i));
        const idx = unidad.piezas.findIndex(p => String(p.id) === String(pieza_id));
        if (idx === -1) return res.status(404).json({ error: 'Pieza no encontrada' });

        const removida = unidad.piezas[idx];
        unidad.piezas.splice(idx, 1);

        if (removida.costo_total && unidad.costo) {
            unidad.costo = Math.max(0, (Number(unidad.costo) || 0) - removida.costo_total);
        }

        const evento = `[Baja de Orden]: Refacción ${removida.descripcion} (P/N: ${removida.numero_parte || 'S/N'}) retirada de orden.`;
        if (!Array.isArray(unidad.historial)) unidad.historial = [];
        unidad.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento,
            tipo: 'pieza_retirada',
            autor: 'Jefe de Taller'
        });

        saveUnidades(unidades);
        registrarMovimientoJornada(unidad_id, 'pieza_retirada', evento, 'Jefe de Taller');

        res.json({ success: true, unidad });
    } catch (err) {
        console.error('Error retirando pieza:', err);
        res.status(500).json({ error: err.message });
    }
});

// 15. Motor IA: Procesar Dictado por Voz (NLP + Redacción Técnica)
app.post('/api/ia/procesar-dictado', async (req, res) => {
    const { transcript, unitId, apiKey } = req.body;
    if (!transcript) {
        return res.status(400).json({ error: 'Falta el texto de dictado' });
    }

    const key = (apiKey || process.env.GEMINI_API_KEY || '').trim();

    if (key) {
        try {
            const prompt = `Actúa como el Ingeniero en Jefe de Mantenimiento de Flotillas de Tractocamiones Diésel.
Analiza la siguiente transcripción verbal del mecánico en patio:
"${transcript}"

${unitId ? `Unidad en contexto: ${unitId}` : 'Determina si menciona un número de unidad.'}

Devuelve un JSON estrictamente con esta estructura:
{
  "unidadDetectada": "string o null si no se menciona y no había contexto",
  "nuevoEstado": "mayor" | "proceso" | "listo" | null,
  "redaccionTecnica": "Redacción estructurada, profesional y técnica para bitácora ejecutiva. Corrige jerga y modismos sin perder datos clave.",
  "refaccionesFaltantes": ["lista de refacciones mencionadas"],
  "fechaProgramada": "YYYY-MM-DD o null si se mencionó una fecha",
  "costoEstimado": number o 0,
  "categoriaFalla": "Motor" | "Frenos" | "Suspensión" | "Hidráulico" | "Neumático/Emisiones" | "Llantas" | "Clima" | "General"
}
Solo entrega el JSON válido, sin markdown ni explicaciones.`;

            const models = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-2.5-flash'];
            for (const model of models) {
                try {
                    const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contents: [{ parts: [{ text: prompt }] }],
                            generationConfig: { response_mime_type: 'application/json', temperature: 0.1 }
                        })
                    });
                    if (geminiRes.ok) {
                        const data = await geminiRes.json();
                        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                        if (text) {
                            const parsed = JSON.parse(text);
                            if (parsed.unidadDetectada) {
                                registrarMovimientoJornada(parsed.unidadDetectada, 'dictado_ia', parsed.redaccionTecnica);
                            }
                            return res.json({ success: true, engine: 'gemini', model, result: parsed });
                        }
                    }
                } catch (e) {
                    console.warn(`Fallo con modelo ${model}:`, e.message);
                }
            }
        } catch (iaErr) {
            console.warn('Error en llamada a Gemini:', iaErr.message);
        }
    }

    const localResult = procesarDictadoOffline(transcript, unitId);
    if (localResult.unidadDetectada) {
        registrarMovimientoJornada(localResult.unidadDetectada, 'dictado_voz', localResult.redaccionTecnica);
    }
    res.json({ success: true, engine: 'offline_nlp', result: localResult });
});

function procesarDictadoOffline(transcript, contextUnitId) {
    const txt = transcript.toLowerCase();

    let unidadDetectada = contextUnitId || null;
    const matchUnidad = txt.match(/(?:unidad|camion|camión|la|el)\s*#?\s*(\d{1,4})/);
    if (matchUnidad) {
        unidadDetectada = matchUnidad[1];
    }

    let nuevoEstado = null;
    if (txt.includes('listo') || txt.includes('lista') || txt.includes('terminado') || txt.includes('entregada') || txt.includes('liberada')) {
        nuevoEstado = 'listo';
    } else if (txt.includes('proceso') || txt.includes('montado') || txt.includes('armando') || txt.includes('trabajando') || txt.includes('taller')) {
        nuevoEstado = 'proceso';
    } else if (txt.includes('presupuesto') || txt.includes('dinero') || txt.includes('parada por') || txt.includes('mayor')) {
        nuevoEstado = 'mayor';
    }

    let fechaProgramada = null;
    const matchFecha = txt.match(/(\d{1,2})\s*(?:de|\/)\s*([a-z]+|\d{1,2})(?:\s*(?:de|\/)\s*(\d{2,4}))?/);
    if (matchFecha) {
        const meses = { enero: '01', febrero: '02', marzo: '03', abril: '04', mayo: '05', junio: '06', julio: '07', agosto: '08', septiembre: '09', octubre: '10', noviembre: '11', diciembre: '12' };
        let dia = matchFecha[1].padStart(2, '0');
        let mes = meses[matchFecha[2]] || matchFecha[2].padStart(2, '0');
        let anio = matchFecha[3] || '2026';
        if (anio.length === 2) anio = '20' + anio;
        fechaProgramada = `${anio}-${mes}-${dia}`;
    }

    let costoEstimado = 0;
    const matchCosto = txt.match(/(?:\$|pesos|costo|cotizacion|cotización)\s*([\d,]+)/);
    if (matchCosto) {
        costoEstimado = parseFloat(matchCosto[1].replace(/,/g, '')) || 0;
    }

    let redaccion = transcript
        .replace(/la verdad es que/gi, '')
        .replace(/oye|mira|fíjate que/gi, '')
        .replace(/está tirando agüita|tira agua/gi, 'fuga en circuito de refrigeración')
        .replace(/trae un ruido raro/gi, 'emisión de ruido anómalo')
        .replace(/están como amarrados|amarrados/gi, 'bloqueados/atascados')
        .replace(/pídelos para|pídelo para/gi, 'requisición requerida para fecha:')
        .trim();

    if (unidadDetectada) {
        redaccion = `Unidad ${unidadDetectada}: ${redaccion.charAt(0).toUpperCase() + redaccion.slice(1)}`;
    }

    return {
        unidadDetectada,
        nuevoEstado,
        redaccionTecnica: redaccion,
        refaccionesFaltantes: [],
        fechaProgramada,
        costoEstimado,
        categoriaFalla: 'General'
    };
}

// 16. Motor IA: Escáner de Documentos / Cotizaciones (Vision AI)
app.post('/api/ia/escanear-documento', upload.single('imagen'), async (req, res) => {
    const key = (req.body.apiKey || process.env.GEMINI_API_KEY || '').trim();
    if (!key) {
        return res.status(400).json({ error: 'Se requiere Gemini API Key para Vision AI OCR' });
    }

    let base64Image = '';
    let mimeType = 'image/jpeg';

    if (req.file) {
        base64Image = fs.readFileSync(req.file.path).toString('base64');
        mimeType = req.file.mimetype;
    } else if (req.body.base64) {
        base64Image = req.body.base64.replace(/^data:image\/[a-z]+;base64,/, '');
    } else {
        return res.status(400).json({ error: 'No se envió imagen' });
    }

    const prompt = `Analiza esta fotografía de una nota, cotización de refacciones o factura para taller mecánico de tractocamiones.
Extrae los siguientes datos en JSON estricto:
{
  "proveedor": "Nombre del proveedor o tienda de refacciones",
  "folio": "Número de nota o cotización",
  "totalMxn": number con el monto total en pesos mexicanos,
  "unidadSugerida": "Número de camión o unidad si aparece escrito, o null",
  "piezas": [
    { "descripcion": "Nombre de la refacción", "cantidad": number, "precio": number }
  ],
  "resumen": "Resumen conciso del documento"
}
Solo JSON válido.`;

    try {
        const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${key}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{
                    parts: [
                        { text: prompt },
                        { inline_data: { mime_type: mimeType, data: base64Image } }
                    ]
                }],
                generationConfig: { response_mime_type: 'application/json', temperature: 0.1 }
            })
        });

        if (!geminiRes.ok) {
            const errBody = await geminiRes.text();
            return res.status(500).json({ error: 'Error de Gemini Vision: ' + errBody });
        }

        const data = await geminiRes.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
        const parsed = JSON.parse(text);
        res.json({ success: true, data: parsed });
    } catch (err) {
        console.error('Error Vision OCR:', err);
        res.status(500).json({ error: err.message });
    }
});

// 17. Motor IA: Resúmenes Ejecutivos On-Demand
app.post('/api/ia/resumen-ejecutivo', async (req, res) => {
    const { pregunta, apiKey } = req.body;
    const unidades = getUnidades();

    const metricas = {
        total: unidades.length,
        porEstado: { mayor: 0, proceso: 0, listo: 0 },
        porSucursal: {},
        inversionTotal: 0,
        unidadesDetenidasPresupuesto: [],
        unidadesListas: [],
        comprasProgramadas: []
    };

    unidades.forEach(u => {
        if (metricas.porEstado[u.estado] !== undefined) metricas.porEstado[u.estado]++;
        metricas.porSucursal[u.sucursal] = (metricas.porSucursal[u.sucursal] || 0) + 1;
        metricas.inversionTotal += (Number(u.costo) || 0);

        if (u.estado === 'mayor') {
            metricas.unidadesDetenidasPresupuesto.push(`Unidad ${u.id} (${u.sucursal}): ${u.reporte} [Costo: $${(u.costo||0).toLocaleString()} MXN]`);
        }
        if (u.estado === 'listo') {
            metricas.unidadesListas.push(`Unidad ${u.id} (${u.sucursal})`);
        }
        if (u.fechaRefaccion) {
            metricas.comprasProgramadas.push(`Unidad ${u.id}: Prog ${u.fechaRefaccion} • ${u.reporte}`);
        }
    });

    const key = (apiKey || process.env.GEMINI_API_KEY || '').trim();
    if (key && pregunta) {
        try {
            const prompt = `Eres el Asistente Ejecutivo de Gerencia para Flotillas Diésel.
Datos actuales en tiempo real del Taller:
${JSON.stringify(metricas, null, 2)}

Pregunta del directivo: "${pregunta}"

Responde con precisión ejecutiva, cifras exactas, tono corporativo profesional y bullets concisos. No inventes datos.`;

            const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
            });

            if (geminiRes.ok) {
                const data = await geminiRes.json();
                const respuesta = data.candidates?.[0]?.content?.parts?.[0]?.text;
                return res.json({ success: true, respuesta, metricas });
            }
        } catch (e) {
            console.warn('Fallo Gemini en resumen:', e.message);
        }
    }

    let respuestaAutomatica = `*Resumen de Estado de Flotilla (${getMxDateSlash()}):*\n\n`;
    respuestaAutomatica += `• Total en Taller: ${metricas.total} unidades\n`;
    respuestaAutomatica += `• En Reparación Mayor / Presupuesto: ${metricas.porEstado.mayor} unidades\n`;
    respuestaAutomatica += `• En Proceso de Reparación: ${metricas.porEstado.proceso} unidades\n`;
    respuestaAutomatica += `• Listas para Entrega: ${metricas.porEstado.listo} unidades\n`;
    respuestaAutomatica += `• Inversión Cotizada Registrada: $${metricas.inversionTotal.toLocaleString()} MXN\n\n`;
    respuestaAutomatica += `*Unidades Detenidas por Presupuesto:*\n${metricas.unidadesDetenidasPresupuesto.map(u => '  - ' + u).join('\n') || '  (Ninguna)'}`;

    res.json({ success: true, respuesta: respuestaAutomatica, metricas });
});

// --- 18. EXPORTACIÓN PROFESIONAL EXCEL PARA DIRECCIÓN / JEFE ---
app.get('/api/exportar-excel-ejecutivo', (req, res) => {
    try {
        const unidades = getUnidades();
        const fechaHoy = getFechaActualISO();

        const prevList = getPreventivos();
        const orden = { considerar: 0, mayor: 1, proceso: 2, listo: 3 };
        const ordenadas = [...unidades].sort((a, b) => (orden[a.estado] ?? 9) - (orden[b.estado] ?? 9));

        const rows = ordenadas.map(u => {
            const p = prevList.find(x => String(x.unidad).trim() === String(u.id).trim() || (Number(x.unidad) > 0 && Number(x.unidad) === Number(u.id)));
            let prevTag = 'Al Día';
            let kmRestPrev = '';
            if (p) {
                const estNorm = (p.estatus || '').toUpperCase().trim();
                kmRestPrev = Number(p.km_restantes) || 0;
                if (estNorm === 'VENCIDO') {
                    prevTag = ` VENCIDO (${kmRestPrev.toLocaleString()} km)`;
                } else if (estNorm.includes('PROXIM')) {
                    prevTag = ` PRÓXIMO (+${kmRestPrev.toLocaleString()} km)`;
                } else {
                    prevTag = ` Al Día (+${kmRestPrev.toLocaleString()} km)`;
                }
            } else {
                prevTag = 'Sin registro';
            }

            const estTablero = u.estado === 'considerar' 
                ? 'A Considerar / Detección' 
                : (u.estado === 'mayor' 
                    ? 'Reparación Mayor / Presupuesto' 
                    : (u.estado === 'proceso' ? 'En Reparación Activa' : 'Lista para Entrega'));

            return {
                'No. Unidad': u.id,
                'Terminal': u.sucursal || 'Apodaca',
                'Estatus Tablero': estTablero,
                'Diagnóstico / Defecto Mecánico': u.defecto || '',
                'Avances Técnicos / Notas': u.notas || u.reporte || '',
                'Folio Almacén': u.folio_almacen ? `#${u.folio_almacen}` : 'Sin folio',
                'Costo Estimado (MXN)': (Number(u.costo) || 0) + (Number(u.costo_refacciones) || 0),
                '¿Le toca Preventivo?': prevTag,
                'Km Restantes Preventivo': kmRestPrev,
                'Fecha Prog. Entrega': u.fechaRefaccion || 'Sin programar'
            };
        });

        // Fila de resumen total
        const totalCosto = unidades.reduce((acc, u) => acc + (Number(u.costo) || 0) + (Number(u.costo_refacciones) || 0), 0);
        rows.push({
            'No. Unidad': 'TOTALES',
            'Terminal': `${unidades.length} Unidades`,
            'Estatus Tablero': `Mayor: ${unidades.filter(u=>u.estado==='mayor').length} | Proceso: ${unidades.filter(u=>u.estado==='proceso').length} | Listas: ${unidades.filter(u=>u.estado==='listo').length}`,
            'Diagnóstico / Defecto Mecánico': `Generado el ${new Date().toLocaleString('es-MX')}`,
            'Avances Técnicos / Notas': 'Reporte Ejecutivo Oficial CESS Flotilla',
            'Folio Almacén': `${unidades.filter(u => u.folio_almacen).length} con folio`,
            'Costo Estimado (MXN)': totalCosto,
            '¿Le toca Preventivo?': 'Corte Oficial',
            'Km Restantes Preventivo': '',
            'Fecha Prog. Entrega': 'Corte Oficial'
        });

        const wb = xlsx.utils.book_new();
        const ws = xlsx.utils.json_to_sheet(rows);

        ws['!cols'] = [
            { wch: 12 }, // Unidad
            { wch: 14 }, // Terminal
            { wch: 32 }, // Estatus Tablero
            { wch: 38 }, // Defecto
            { wch: 48 }, // Notas
            { wch: 16 }, // Folio Almacén
            { wch: 22 }, // Costo
            { wch: 30 }, // ¿Le toca Preventivo?
            { wch: 22 }, // Km Restantes Preventivo
            { wch: 22 }  // Fecha Prog
        ];

        xlsx.utils.book_append_sheet(wb, ws, 'Bitácora Flotilla CESS');
        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const filename = `Bitacora_Ejecutiva_Flotilla_CESS_${fechaHoy}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(buf);
    } catch (err) {
        console.error('Error generando Excel ejecutivo:', err);
        res.status(500).json({ error: 'Error al generar Excel: ' + err.message });
    }
});

// --- 19. GESTIÓN DE TÚNEL REMOTO CLOUDFLARE PARA COMPARTIR EN VIVO (PERSISTENTE CON WATCHDOG) ---
const https = require('https');
const TUNNEL_URL_FILE = path.join(__dirname, 'active_taller_tunnel_url.txt');
let tunnelProcess = null;
let currentTunnelUrl = null;
let watchdogFallosConsecutivos = 0;

if (fs.existsSync(TUNNEL_URL_FILE)) {
    try {
        const saved = fs.readFileSync(TUNNEL_URL_FILE, 'utf8').trim();
        if (saved && saved.startsWith('https://') && !saved.includes('api.trycloudflare.com')) currentTunnelUrl = saved;
    } catch (e) {}
}

async function verificarSiTunelEstaVivo(url) {
    if (!url || !url.startsWith('https://')) return false;
    return new Promise((resolve) => {
        try {
            const req = https.get(url, { timeout: 12000 }, (res) => {
                if (res.statusCode < 500) resolve(true);
                else resolve(false);
            });
            req.on('error', () => resolve(false));
            req.on('timeout', () => { req.destroy(); resolve(false); });
        } catch (e) {
            resolve(false);
        }
    });
}

let tunnelFailCount = 0;
function iniciarTunelAutomatico() {
    // 1. Si ya tenemos una URL guardada en archivo y el proceso sigue corriendo, conservarlo
    if (tunnelProcess) return;

    const cloudflaredPath = path.join(__dirname, 'almacen-app', 'cloudflared.exe');
    if (!fs.existsSync(cloudflaredPath) || process.env.RENDER || process.env.IS_CLOUD) {
        return;
    }

    if (tunnelFailCount > 5) {
        // Pausar reintentos agresivos para evitar sobrecarga si no hay salida a internet
        setTimeout(() => { tunnelFailCount = 0; iniciarTunelAutomatico(); }, 60000);
        return;
    }

    try {
        const { spawn } = require('child_process');
        const logFile = path.join(__dirname, 'cloudflared_taller.log');
        const outStream = fs.createWriteStream(logFile, { flags: 'a' });

        // --ha-connections 4 y --retries 20 para máxima resiliencia sin rotación de URL
        tunnelProcess = spawn(cloudflaredPath, [
            'tunnel',
            '--ha-connections', '4',
            '--retries', '20',
            '--url', `http://localhost:${PORT}`
        ], {
            detached: true,
            stdio: ['ignore', 'pipe', 'pipe']
        });

        if (typeof tunnelProcess.unref === 'function') {
            tunnelProcess.unref();
        }

        const checkOutput = (data) => {
            const str = data.toString();
            try { outStream.write(str); } catch (e) {}

            if (str.includes('Unauthorized: Tunnel not found') || str.includes('Tunnel not found') || str.includes('failed to request quick Tunnel')) {
                console.warn('[Cloudflare Tunnel] Sesión del túnel expirada por Cloudflare. Reiniciando proceso de túnel en 2 segundos...');
                if (tunnelProcess) {
                    try { tunnelProcess.kill(); } catch (e) {}
                    try {
                        const { execSync } = require('child_process');
                        execSync('taskkill /f /im cloudflared.exe', { stdio: 'ignore' });
                    } catch (e) {}
                    tunnelProcess = null;
                }
                setTimeout(() => iniciarTunelAutomatico(), 2000);
                return;
            }

            const matches = str.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/g);
            if (matches) {
                for (const m of matches) {
                    if (!m.includes('api.trycloudflare.com')) {
                        currentTunnelUrl = m;
                        try { fs.writeFileSync(TUNNEL_URL_FILE, currentTunnelUrl, 'utf8'); } catch (e) {}
                        console.log('>>> [Cloudflare Tunnel] Enlace público en vivo 100% operativo:', currentTunnelUrl);
                        break;
                    }
                }
            }
        };

        tunnelProcess.stdout.on('data', checkOutput);
        tunnelProcess.stderr.on('data', checkOutput);

        tunnelProcess.on('close', () => {
            tunnelFailCount++;
            console.log('[Cloudflare Tunnel] Proceso finalizado. Reintento en 5s...');
            tunnelProcess = null;
            setTimeout(() => iniciarTunelAutomatico(), 5000);
        });
    } catch (e) {
        console.warn('[Cloudflare] Error iniciando túnel automático:', e.message);
    }
}

// Monitor no destructivo: NUNCA matar el proceso cloudflared. Cloudflare es auto-recuperable.
setInterval(() => {
    const cloudflaredPath = path.join(__dirname, 'almacen-app', 'cloudflared.exe');
    if (!fs.existsSync(cloudflaredPath) || process.env.RENDER || process.env.IS_CLOUD) return;
    if (!tunnelProcess) {
        iniciarTunelAutomatico();
    }
}, 15000);

app.get('/api/version', (req, res) => {
    let htmlMtime = Date.now();
    try {
        const stats = fs.statSync(path.join(__dirname, 'index.html'));
        htmlMtime = stats.mtimeMs;
    } catch (e) {}

    const host = req.get('host') || '';
    const isLocalhost = host.includes('localhost') || host.includes('127.0.0.1') || host.startsWith('192.168.');
    let effectiveUrl = currentTunnelUrl;
    if (!isLocalhost && host) {
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        effectiveUrl = `${proto}://${host}`;
    }

    const unidades = getUnidades() || [];
    const jornada = getJornadaActual() || {};

    res.json({
        success: true,
        version: '1.4.0',
        lastUpdated: htmlMtime,
        dataTimestamp: ultimaMarcaTiempoDatos,
        unitsCount: unidades.length,
        activeTunnel: effectiveUrl,
        jornadaFecha: jornada.fecha || null
    });
});

app.get('/api/tunnel-status', async (req, res) => {
    if (fs.existsSync(TUNNEL_URL_FILE)) {
        try {
            const saved = fs.readFileSync(TUNNEL_URL_FILE, 'utf8').trim();
            if (saved && saved.startsWith('http')) currentTunnelUrl = saved;
        } catch (e) {}
    }

    const host = req.get('host') || '';
    const isLocalhost = host.includes('localhost') || host.includes('127.0.0.1') || host.startsWith('192.168.');
    let effectiveUrl = currentTunnelUrl;
    if (!isLocalhost && host) {
        const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
        effectiveUrl = `${proto}://${host}`;
    }

    if (!effectiveUrl && !tunnelProcess) {
        iniciarTunelAutomatico();
    }

    const currentIp = getLocalIp();
    res.json({
        active: Boolean(effectiveUrl),
        url: effectiveUrl || null,
        localUrl: `http://${currentIp}:${PORT}`,
        localHostUrl: `http://localhost:${PORT}`
    });
});

app.post('/api/iniciar-tunel', async (req, res) => {
    if (currentTunnelUrl) {
        return res.json({ success: true, url: currentTunnelUrl, alreadyRunning: true });
    }

    iniciarTunelAutomatico();

    let attempts = 0;
    const interval = setInterval(() => {
        attempts++;
        if (currentTunnelUrl) {
            clearInterval(interval);
            return res.json({ success: true, url: currentTunnelUrl });
        }
        if (attempts >= 25) { // 10 segundos
            clearInterval(interval);
            return res.json({ 
                success: true, 
                url: currentTunnelUrl || `http://${getLocalIp()}:${PORT}`, 
                note: 'Túnel en proceso, usando IP local como respaldo' 
            });
        }
    }, 400);
});

// --- 20. ENDPOINT RÁPIDO PARA DRAG & DROP Y EDICIÓN INMEDIATA ---
app.post('/api/unidad/:id/mover', (req, res) => {
    const unitId = String(req.params.id).trim();
    const { nuevoEstado } = req.body;
    if (!['considerar', 'mayor', 'proceso', 'listo'].includes(nuevoEstado)) {
        return res.status(400).json({ error: 'Estado inválido' });
    }

    let unidades = getUnidades();
    let unidad = unidades.find(u => String(u.id) === unitId);
    let esArchivada = false;
    let archivadas = [];
    if (!unidad) {
        archivadas = getUnidadesArchivadas();
        unidad = archivadas.find(u => String(u.id) === unitId);
        esArchivada = Boolean(unidad);
    }
    if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada en el sistema' });

    const anterior = unidad.estado;
    const ahoraIso = new Date().toISOString();
    unidad.estado = nuevoEstado;
    unidad.estadoModificadoManualmente = true;
    unidad.estadoTimestamp = Date.now();
    if (!unidad.fecha_ingreso && anterior === 'considerar' && nuevoEstado !== 'considerar') {
        unidad.fecha_ingreso = ahoraIso;
    }
    if (nuevoEstado === 'listo') {
        if (anterior !== 'listo' || !unidad.fecha_listo) {
            unidad.fecha_listo = ahoraIso;
        }
    } else if (anterior === 'listo') {
        unidad.fecha_listo = null;
    }

    const nombres = {
        considerar: 'A Considerar / En Evaluación',
        mayor: 'Reparación Mayor ($$)',
        proceso: 'En Reparación Activa',
        listo: 'Listas para Entrega'
    };
    const desc = `Movimiento rápido: De '${nombres[anterior] || anterior}' a '${nombres[nuevoEstado]}'`;

    if (!unidad.historial) unidad.historial = [];
    unidad.historial.unshift({
        fecha: new Date().toLocaleString('es-MX'),
        timestamp_iso: ahoraIso,
        evento: desc,
        tipo: 'movimiento_kanban',
        autor: req.body.autor || 'Jefe de Taller'
    });

    if (esArchivada) {
        saveUnidadesArchivadas(archivadas);
    } else {
        saveUnidades(unidades);
    }
    registrarMovimientoJornada(unitId, 'movimiento_kanban', desc, req.body.autor || 'Jefe de Taller');

    const almMover = getAlmacenData();
    const tiemposMov = calcularTiemposReparacionItem(unidad, almMover.movimientos || []);
    res.json({ success: true, unidad, tiempos: tiemposMov });
});

// --- 21. REGISTRO RÁPIDO DE AVANCES EN TARJETAS Y EXPEDIENTE ---
app.post('/api/unidad/:id/avance', (req, res) => {
    const rawId = String(req.params.id || '').trim();
    const unitId = rawId.replace(/^(?:UNIDAD|TRACTOR|REMOLQUE|CAJA|CTS)[\s\-_#]*/i, '').replace(/^#/, '').trim() || rawId;
    const { texto, mecanico, porcentaje, autor } = req.body;
    if (!texto || !texto.trim()) {
        return res.status(400).json({ error: 'El texto del avance es requerido' });
    }

    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let remolques = getRemolques();
    let esArchivada = false;
    let esRemolque = false;

    const matchStrict = (x) => String(x.id).trim().toUpperCase() === unitId.toUpperCase() || String(x.id).trim().toUpperCase() === rawId.toUpperCase();
    let unidad = unidades.find(matchStrict);
    if (!unidad) {
        unidad = archivadas.find(matchStrict);
        if (unidad) esArchivada = true;
    }
    if (!unidad) {
        unidad = remolques.find(matchStrict);
        if (unidad) esRemolque = true;
    }
    if (!unidad) {
        // Crear expediente histórico en archivadas si la unidad solo estaba en Almacén/Flota
        unidad = {
            id: unitId,
            sucursal: 'Flota CESS',
            estado: 'archivada',
            archivada: true,
            defecto: 'Seguimiento / Historial de Unidad',
            reporte: 'Expediente iniciado desde Historial por Unidad',
            costo: 0,
            costo_refacciones: 0,
            avances: [],
            historial: [],
            piezas: []
        };
        archivadas.unshift(unidad);
        esArchivada = true;
    }

    if (!Array.isArray(unidad.avances)) unidad.avances = [];
    const now = new Date();
    const hora = getMxTimeStr(now, false);
    const fecha = getMxDateSlash(now);

    const nuevoAvance = {
        id: `av_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        texto: texto.trim(),
        mecanico: (mecanico || '').trim(),
        porcentaje: Number(porcentaje) || null,
        autor: autor || (mecanico || 'Jefe de Taller'),
        fecha,
        hora,
        timestamp: Date.now()
    };

    unidad.avances.unshift(nuevoAvance);
    unidad.ultimo_avance = {
        texto: nuevoAvance.texto,
        mecanico: nuevoAvance.mecanico,
        hora: nuevoAvance.hora,
        fecha: nuevoAvance.fecha,
        porcentaje: nuevoAvance.porcentaje
    };

    if (!Array.isArray(unidad.historial)) unidad.historial = [];
    unidad.historial.unshift({
        fecha: `${fecha}, ${hora}`,
        evento: `Avance registrado: "${nuevoAvance.texto}"${nuevoAvance.mecanico ? ' (Mec: ' + nuevoAvance.mecanico + ')' : ''}`,
        tipo: 'avance_reparacion',
        autor: nuevoAvance.autor
    });

    if (esRemolque) {
        saveRemolques(remolques);
    } else if (esArchivada) {
        saveUnidadesArchivadas(archivadas);
    } else {
        saveUnidades(unidades);
    }
    try { registrarMovimientoJornada(unitId, 'avance_reparacion', `Avance: ${nuevoAvance.texto}`, nuevoAvance.autor); } catch(e){}

    res.json({ success: true, unidad, avance: nuevoAvance });
});

// --- 22. VINCULACIÓN DE FOLIOS DE ALMACÉN Y COSTOS POR UNIDAD ---
app.get('/api/almacen/folio/:folio', (req, res) => {
    const folioBuscado = String(req.params.folio || '').trim();
    if (!folioBuscado) return res.status(400).json({ error: 'Folio requerido' });

    const almacenData = getAlmacenData();
    const movimientos = (almacenData.movimientos || []).filter(m => 
        String(m.folio || '').trim() === folioBuscado && (m.tipo === 'S' || !m.tipo)
    );

    const catalog = almacenData.catalog || {};
    let costoTotal = 0;
    const items = movimientos.map(m => {
        const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
        const pu = getPiezaPrecioUnitario(m, catalog);
        const cant = Number(m.cantidad) || 1;
        const total = pu * cant;
        costoTotal += total;
        return {
            ...m,
            descripcion: m.descripcion || itemCat.descripcion || 'Refacción sin descripción',
            numero_parte: m.numero_parte || itemCat.numero_parte || '',
            marca: m.marca || itemCat.marca || '',
            precio_unitario: pu,
            costo_total: total
        };
    });

    res.json({
        success: true,
        folio: folioBuscado,
        count: items.length,
        costoTotal,
        costo_total: costoTotal,
        items,
        unidad_camion: items[0]?.unidad_camion || null,
        solicitante: items[0]?.solicitante || null,
        fecha: items[0]?.fecha || null
    });
});

app.post('/api/unidad/:id/vincular-folio', (req, res) => {
    const unitId = String(req.params.id).trim();
    const { folio } = req.body;
    if (!folio) return res.status(400).json({ error: 'Folio requerido' });

    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let esArchivada = false;
    let unidad = unidades.find(u => String(u.id) === unitId);
    if (!unidad) {
        unidad = archivadas.find(u => String(u.id) === unitId);
        if (unidad) esArchivada = true;
    }
    if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

    const almacenData = getAlmacenData();
    const movimientos = (almacenData.movimientos || []).filter(m => 
        String(m.folio || '').trim() === String(folio).trim()
    );

    const catalog = almacenData.catalog || {};
    let costoRefacciones = 0;
    const piezasSurtidas = movimientos.map((m, idx) => {
        const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
        const pu = getPiezaPrecioUnitario(m, catalog);
        const cant = Number(m.cantidad) || 1;
        const total = pu * cant;
        costoRefacciones += total;
        return {
            id: `pz_alm_${m.id || Date.now()}_${idx}`,
            id_pieza: m.id_pieza,
            descripcion: m.descripcion || itemCat.descripcion || 'Refacción',
            numero_parte: m.numero_parte || itemCat.numero_parte || '',
            marca: m.marca || itemCat.marca || '',
            cantidad: cant,
            unidad_medida: m.unidad || 'PZ',
            precio_unitario: pu,
            costo_total: total,
            folio_almacen: folio,
            estado: 'RECIBIDA_TALLER',
            fecha_recepcion: m.fecha || new Date().toISOString()
        };
    });

    unidad.folio_almacen = String(folio).trim();

    // Conservar servicios externos y piezas manuales previas (no piezas viejas de otros folios de almacén)
    const piezasExternas = (Array.isArray(unidad.piezas) ? unidad.piezas : []).filter(p => 
        p.es_servicio || p.tipo_item === 'SERVICIO' || (p.id_pieza && (p.id_pieza.startsWith('servicios_externos') || p.id_pieza.startsWith('externo') || p.id_pieza === 'SERVICIO')) || p.proveedor_oc || p.folio_oc
    );
    const costoExternas = Math.round(piezasExternas.reduce((s, p) => s + (Number(p.costo_total) || (Number(p.cantidad || 1) * Number(p.precio_unitario || 0))), 0) * 100) / 100;

    unidad.piezas = [...piezasExternas, ...piezasSurtidas];
    unidad.costo_refacciones = Math.round((costoRefacciones + costoExternas) * 100) / 100;

    // Actualizar costo total de la unidad
    unidad.costo = Math.round(((Number(unidad.costo_mano_obra) || 0) + (Number(unidad.costo_externo) || 0) + unidad.costo_refacciones) * 100) / 100;

    const desc = `Vinculado Folio Almacén #${folio}: ${piezasSurtidas.length} refacciones ($${costoRefacciones.toLocaleString()} MXN)`;
    if (!Array.isArray(unidad.historial)) unidad.historial = [];
    unidad.historial.unshift({
        fecha: new Date().toLocaleString('es-MX'),
        evento: desc,
        tipo: 'vinculacion_almacen',
        autor: req.body.autor || 'Encargado de Taller'
    });

    if (esArchivada) {
        saveUnidadesArchivadas(archivadas);
    } else {
        saveUnidades(unidades);
    }
    registrarMovimientoJornada(unitId, 'vinculacion_almacen', desc, req.body.autor || 'Encargado de Taller');

    res.json({ success: true, archivada: esArchivada, unidad, itemsVinculados: piezasSurtidas.length, costoRefacciones });
});

// --- GENERAR O SOLICITAR NUEVO FOLIO DE ALMACÉN DESDE TALLER ---
app.post('/api/unidad/:id/generar-folio-almacen', (req, res) => {
    const unitId = String(req.params.id).trim();
    const { folio, motivo, refacciones, solicitante } = req.body;
    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let esArchivada = false;
    let unidad = unidades.find(u => String(u.id) === unitId);
    if (!unidad) {
        unidad = archivadas.find(u => String(u.id) === unitId);
        if (unidad) esArchivada = true;
    }
    if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });

    const almacenData = getAlmacenData();
    let nuevoFolio = String(folio || '').trim();
    if (!nuevoFolio) {
        // Generar consecutivo inteligente en rango 4000
        let maxF = 4075;
        (almacenData.movimientos || []).forEach(m => {
            const n = parseInt(m.folio, 10);
            if (!isNaN(n) && n >= 4000 && n < 9999 && n > maxF) maxF = n;
        });
        (almacenData.folios_taller || []).forEach(f => {
            const n = parseInt(f.folio, 10);
            if (!isNaN(n) && n >= 4000 && n < 9999 && n > maxF) maxF = n;
        });
        nuevoFolio = String(maxF + 1);
    }

    unidad.folio_almacen = nuevoFolio;
    const desc = `Generado Folio de Almacén #${nuevoFolio}: ${motivo || 'Requisición de refacciones para reparación'}. Refacciones solicitadas: ${refacciones || 'Por surtir en almacén'}`;
    
    if (!Array.isArray(unidad.historial)) unidad.historial = [];
    unidad.historial.unshift({
        fecha: getMxDateSlash() + ' ' + getMxTimeStr(new Date(), false),
        evento: desc,
        tipo: 'generacion_folio_almacen',
        autor: solicitante || 'Encargado de Taller'
    });

    // Registrar en folios_taller de almacen_datos.json
    if (!Array.isArray(almacenData.folios_taller)) almacenData.folios_taller = [];
    const yaExisteIndex = almacenData.folios_taller.findIndex(f => String(f.folio).trim() === nuevoFolio);
    const regFolio = {
        folio: nuevoFolio,
        unidad: unitId,
        solicitante: solicitante || 'Encargado de Taller',
        motivo: motivo || unidad.reporte || 'Reparación en taller',
        refacciones_solicitadas: refacciones || 'Evaluación técnica',
        fecha: getMxDateISO(),
        hora: getMxTimeStr(new Date(), false),
        estado_taller: unidad.estado || 'proceso',
        estatus: 'ABIERTO',
        creado_desde: 'Taller Pro CESS',
        timestamp: new Date().toISOString()
    };

    if (yaExisteIndex !== -1) {
        almacenData.folios_taller[yaExisteIndex] = regFolio;
    } else {
        almacenData.folios_taller.unshift(regFolio);
    }
    saveAlmacenData(almacenData);
    if (esArchivada) {
        saveUnidadesArchivadas(archivadas);
    } else {
        saveUnidades(unidades, solicitante || 'Encargado de Taller');
    }
    registrarMovimientoJornada(unitId, 'generacion_folio_almacen', desc, solicitante || 'Encargado de Taller');

    res.json({
        success: true,
        archivada: esArchivada,
        folio: nuevoFolio,
        unidad,
        mensaje: `Folio #${nuevoFolio} registrado en Almacén CESS y vinculado a Unidad ${unitId}`
    });
});

// --- SINCRONIZACIÓN MANUAL DE ALMACÉN PARA UNA UNIDAD ESPECÍFICA (ACTIVA O ARCHIVADA) ---
app.post('/api/unidad/:id/sincronizar-almacen', (req, res) => {
    const unitId = String(req.params.id).trim();
    try {
        sincronizarFoliosConAlmacen(`Sync manual Unidad ${unitId}`);
    } catch(e) {}
    const unidades = getUnidades();
    const archivadas = getUnidadesArchivadas();
    const unidad = unidades.find(u => String(u.id).trim() === unitId) || archivadas.find(u => String(u.id).trim() === unitId);
    if (!unidad) return res.status(404).json({ error: 'Unidad no encontrada' });
    res.json({ success: true, unidad });
});

// --- CONSULTAR FOLIOS DISPONIBLES O EXISTENTES EN ALMACÉN PARA UNA UNIDAD O GENERAL ---
app.get('/api/almacen/folios-disponibles', (req, res) => {
    try {
        const uTarget = String(req.query.unidad || '').trim().toUpperCase();
        const uClean = uTarget.replace(/^0+/, '');

        const almacenData = getAlmacenData() || {};
        const movimientos = Array.isArray(almacenData.movimientos) ? almacenData.movimientos : [];
        const catalog = (almacenData.catalog && typeof almacenData.catalog === 'object') ? almacenData.catalog : {};
        const foliosTaller = Array.isArray(almacenData.folios_taller) ? almacenData.folios_taller : [];

        const foliosMap = new Map();

        movimientos.forEach(m => {
            if (!m || m.anulado || (m.tipo && m.tipo !== 'S' && m.tipo !== 'E/S')) return;
            const fol = String(m.folio || '').trim();
            if (!fol) return;

            const mU = String(m.unidad_camion || '').trim().toUpperCase();
            const mUClean = mU.replace(/^0+/, '');
            const coincideUnidad = !uTarget || (mU && (mU === uTarget || (uClean && mUClean === uClean)));

            if (!foliosMap.has(fol)) {
                foliosMap.set(fol, {
                    folio: fol,
                    unidad: m.unidad_camion || '',
                    coincide_unidad: Boolean(coincideUnidad),
                    count: 0,
                    costo_total: 0,
                    costoTotal: 0,
                    fecha: m.fecha || '',
                    solicitante: m.solicitante || '',
                    items: []
                });
            }

            const fObj = foliosMap.get(fol);
            const pu = getPiezaPrecioUnitario(m, catalog);
            const cant = Number(m.cantidad) || 1;
            const total = pu * cant;

            fObj.count += cant;
            fObj.costo_total += total;
            fObj.costoTotal += total;
            if (m.fecha && (!fObj.fecha || m.fecha > fObj.fecha)) fObj.fecha = m.fecha;
            if (m.solicitante && !fObj.solicitante) fObj.solicitante = m.solicitante;
            if (coincideUnidad) fObj.coincide_unidad = true;
            if (!fObj.unidad && m.unidad_camion) fObj.unidad = m.unidad_camion;

            fObj.items.push({
                id_pieza: m.id_pieza,
                descripcion: m.descripcion || 'Refacción',
                numero_parte: m.numero_parte || '',
                cantidad: cant,
                precio_unitario: pu,
                costo_total: total
            });
        });

        foliosTaller.forEach(ft => {
            if (!ft) return;
            const fol = String(ft.folio || '').trim();
            if (!fol) return;
            const ftU = String(ft.unidad || '').trim().toUpperCase();
            const ftUClean = ftU.replace(/^0+/, '');
            const coincideUnidad = !uTarget || (ftU && (ftU === uTarget || (uClean && ftUClean === uClean)));

            if (!foliosMap.has(fol)) {
                foliosMap.set(fol, {
                    folio: fol,
                    unidad: ft.unidad || '',
                    coincide_unidad: Boolean(coincideUnidad),
                    count: 0,
                    costo_total: 0,
                    costoTotal: 0,
                    fecha: ft.fecha || '',
                    solicitante: ft.solicitante || '',
                    motivo: ft.motivo || '',
                    items: []
                });
            }
        });

        let lista = Array.from(foliosMap.values());
        if (uTarget) {
            lista.sort((a, b) => {
                if (a.coincide_unidad && !b.coincide_unidad) return -1;
                if (!a.coincide_unidad && b.coincide_unidad) return 1;
                return (b.fecha || '').localeCompare(a.fecha || '');
            });
        } else {
            lista.sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
        }

        res.json({
            success: true,
            unidad_consultada: uTarget || null,
            total: lista.length,
            folios: lista.slice(0, 30)
        });
    } catch (err) {
        console.error('Error en /api/almacen/folios-disponibles:', err.message);
        res.json({
            success: false,
            error: err.message,
            folios: []
        });
    }
});

// --- SINCRONIZACIÓN DIRECTA DE ALMACÉN COMPLETO A TALLER ---
app.post('/api/sync-almacen-data', (req, res) => {
    const data = req.body;
    if (!data || typeof data !== 'object') {
        return res.status(400).json({ error: 'Datos de almacén inválidos' });
    }
    try {
        saveAlmacenData(data);
        if (typeof almacenAppModule !== 'undefined' && almacenAppModule && typeof almacenAppModule.reloadStore === 'function') {
            almacenAppModule.reloadStore();
        }
        sincronizarFoliosConAlmacen('Sync Directo API Almacén');
        res.json({
            success: true,
            movimientos: (data.movimientos || []).length,
            catalog: Object.keys(data.catalog || {}).length,
            timestamp: new Date().toISOString()
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- LISTAR TODOS LOS FOLIOS DE TALLER ACTIVOS PARA ALMACÉN ---
app.get('/api/almacen/folios-taller', (req, res) => {
    const almacenData = getAlmacenData();
    const movimientos = almacenData.movimientos || [];
    const catalog = almacenData.catalog || {};
    const unidades = getUnidades();
    const foliosRegistrados = almacenData.folios_taller || [];

    // Mapear cada unidad con folio vinculado
    const foliosMap = new Map();

    // 1. Agregar folios que están en el tablero de taller
    unidades.forEach(u => {
        if (!u.folio_almacen) return;
        const fol = String(u.folio_almacen).trim();
        foliosMap.set(fol, {
            folio: fol,
            unidad: u.id,
            estado_taller: u.estado || 'proceso',
            defecto: u.defecto || u.reporte || 'Reparación en taller',
            solicitante: 'Encargado de Taller',
            fecha_apertura: u.fecha_ingreso || getMxDateISO(),
            piezas: [],
            costo_acumulado: 0
        });
    });

    // 2. Agregar folios registrados en almacen_datos.json
    foliosRegistrados.forEach(fr => {
        const fol = String(fr.folio).trim();
        if (!foliosMap.has(fol)) {
            foliosMap.set(fol, {
                folio: fol,
                unidad: fr.unidad || '--',
                estado_taller: fr.estado_taller || 'proceso',
                defecto: fr.motivo || fr.refacciones_solicitadas || 'Reparación en taller',
                solicitante: fr.solicitante || 'Encargado de Taller',
                fecha_apertura: fr.fecha || getMxDateISO(),
                piezas: [],
                costo_acumulado: 0
            });
        }
    });

    // 3. Asociar salidas y calcular costos
    const foliosLista = Array.from(foliosMap.values()).map(f => {
        const movs = movimientos.filter(m => String(m.folio).trim() === f.folio && (m.tipo === 'S' || !m.tipo));
        let costoTotal = 0;
        const piezas = movs.map(m => {
            const itemCat = catalog[m.id_pieza] || {};
            const pu = Number(m.precio_unitario !== undefined ? m.precio_unitario : (itemCat.precio_unitario || 0));
            const cant = Number(m.cantidad) || 1;
            const sub = pu * cant;
            costoTotal += sub;
            return {
                id_movimiento: m.id,
                id_pieza: m.id_pieza,
                numero_parte: m.numero_parte || itemCat.numero_parte || '',
                descripcion: m.descripcion || itemCat.descripcion || 'Refacción',
                cantidad: cant,
                precio_unitario: pu,
                subtotal: sub,
                fecha: m.fecha || '',
                hora: m.hora || ''
            };
        });

        f.piezas = piezas;
        f.costo_acumulado = costoTotal;
        f.estatus = piezas.length > 0 ? 'CON_REFACCIONES_SURTIDAS' : 'PENDIENTE_SURTIR';
        return f;
    });

    res.json({ success: true, count: foliosLista.length, folios: foliosLista });
});

// --- SURTIR REFACCIÓN DIRECTAMENTE A UN FOLIO DE TALLER ---
app.post('/api/almacen/folio/:folio/surtir-pieza', (req, res) => {
    const folio = String(req.params.folio).trim();
    const { id_pieza, cantidad, solicitante, notas } = req.body;
    const cant = Number(cantidad) || 1;

    const almacenData = getAlmacenData();
    const item = (almacenData.catalog || {})[id_pieza];
    if (!item) {
        return res.status(404).json({ error: 'Refacción no encontrada en el catálogo de almacén' });
    }

    // Descontar inventario
    item.stock_actual = (Number(item.stock_actual) || 0) - cant;

    const now = new Date();
    const fecha = getMxDateISO(now);
    const hora = getMxTimeStr(now, false);

    // Determinar unidad asociada (en tablero activo o archivada)
    const unidades = getUnidades();
    const archivadas = getUnidadesArchivadas();
    const uMatch = unidades.find(u => String(u.folio_almacen).trim() === folio) || archivadas.find(u => String(u.folio_almacen).trim() === folio);
    const unidadCamion = uMatch ? uMatch.id : (req.body.unidad_camion || '');

    const mov = {
        id: `mov_${Date.now()}_${Math.round(Math.random() * 1000)}`,
        tipo: 'S',
        fecha,
        hora,
        id_pieza: item.id || id_pieza,
        numero_parte: item.numero_parte || '',
        descripcion: item.descripcion || '',
        marca: item.marca || '',
        almacen: item.almacen || 'Almacén de Refacciones',
        almacen_id: item.almacen_id || 'refacciones',
        ubicacion: `${item.rack || 'Rack 1'} / ${item.nivel || 'Nivel 1'}`,
        cantidad: cant,
        unidad_camion: String(unidadCamion).toUpperCase(),
        folio: folio,
        solicitante: solicitante || (uMatch ? `Taller Unidad ${uMatch.id}` : 'Taller Pro'),
        precio_unitario: Number(item.precio_unitario || 0),
        notas: notas || 'Surtido desde Centro de Vinculación Taller-Almacén',
        timestamp: now.toISOString()
    };

    if (!Array.isArray(almacenData.movimientos)) almacenData.movimientos = [];
    almacenData.movimientos.unshift(mov);
    saveAlmacenData(almacenData);

    // Sincronizar inmediatamente con Taller
    sincronizarFoliosConAlmacen('Despacho Inmediato Almacén');

    res.json({
        success: true,
        movimiento: mov,
        mensaje: `${cant} PZ de "${item.descripcion}" surtidas al Folio #${folio} de Unidad ${unidadCamion || ''}`
    });
});

// --- MODIFICAR PIEZA O CANTIDAD EN FOLIO DE ALMACÉN ---
app.post('/api/almacen/folio/:folio/modificar-pieza', (req, res) => {
    const folio = String(req.params.folio).trim();
    const { id_movimiento, nueva_cantidad, nuevo_precio_unitario } = req.body;
    const almacenData = getAlmacenData();
    const mov = (almacenData.movimientos || []).find(m => String(m.id) === String(id_movimiento));
    if (!mov) {
        return res.status(404).json({ error: 'Movimiento no encontrado en la bitácora de almacén' });
    }

    const cantAnterior = Number(mov.cantidad) || 0;
    const cantNueva = Number(nueva_cantidad);
    const item = (almacenData.catalog || {})[mov.id_pieza];

    if (cantNueva <= 0) {
        // Devolución completa de la refacción
        if (item) item.stock_actual = (Number(item.stock_actual) || 0) + cantAnterior;
        almacenData.movimientos = almacenData.movimientos.filter(m => String(m.id) !== String(id_movimiento));
    } else {
        const dif = cantNueva - cantAnterior;
        if (item) item.stock_actual = (Number(item.stock_actual) || 0) - dif;
        mov.cantidad = cantNueva;
        if (nuevo_precio_unitario !== undefined) {
            const nuevoP = Number(nuevo_precio_unitario);
            mov.precio_unitario = nuevoP;
            if (item && (!item.precio_unitario || Number(item.precio_unitario) === 0)) {
                item.precio_unitario = nuevoP;
            }
        }
    }

    saveAlmacenData(almacenData);
    sincronizarFoliosConAlmacen('Ajuste de Pieza en Almacén');

    res.json({
        success: true,
        mensaje: cantNueva <= 0 
            ? 'Pieza devuelta al stock de almacén y retirada de la unidad'
            : 'Cantidad y costo actualizados en Almacén y reflejados en Taller'
    });
});

// --- 23. MÓDULO DE MANTENIMIENTOS PREVENTIVOS (VINCULADO A SISTEMA DE CONTROL CESS COMBUSTIBLE EN VIVO) ---
app.get('/api/preventivos', async (req, res) => {
    const manualSync = req.query.sync === 'true';
    if (manualSync || !cachePreventivosFirestore) {
        try {
            await sincronizarPreventivosConFirestore(manualSync);
        } catch(e) {}
    } else if (Date.now() - ultimoSyncFirestore > 300000) {
        sincronizarPreventivosConFirestore(false).catch(() => {});
    }
    const cacheData = getPreventivosData();
    const list = cacheData.preventivos || [];
    const stats = cacheData.stats || {
        total: list.length,
        vigentes: list.filter(p => (p.estatus || '').toUpperCase() === 'VIGENTE').length,
        vencidos: list.filter(p => (p.estatus || '').toUpperCase() === 'VENCIDO').length,
        proximos: list.filter(p => (p.estatus || '').toUpperCase() === 'PRÓXIMO' || (p.estatus || '').toUpperCase() === 'PROXIMO').length
    };
    
    const unidadParam = req.query.unidad ? String(req.query.unidad).trim() : null;
    if (unidadParam) {
        const item = list.find(p => String(p.unidad).trim() === unidadParam);
        return res.json({ success: true, item: item || null });
    }

    res.json({
        success: true,
        source: 'Control Oficial de Flota CESS • Sincronización en Tiempo Real',
        data: list,
        preventivos: list,
        stats,
        resumen: stats,
        count: list.length,
        timestamp: cacheData.timestamp || new Date().toISOString()
    });
});

app.post('/api/preventivos/sync-snapshot', (req, res) => {
    try {
        const { preventivos, bitacora } = req.body || {};
        if (!Array.isArray(preventivos) && !Array.isArray(bitacora)) {
            return res.status(400).json({ success: false, error: 'Se requiere lista de preventivos o bitácora' });
        }
        const prevs = Array.isArray(preventivos) ? preventivos : ((cachePreventivosFirestore && cachePreventivosFirestore.preventivos) || []);
        const bit = Array.isArray(bitacora) ? bitacora : null;
        const cacheData = persistirPreventivosCacheGlobal(prevs, bit, 'Firebase SDK Browser Realtime Bridge');
        res.json({ success: true, stats: cacheData ? cacheData.stats : null });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/preventivos/sincronizar-firestore', async (req, res) => {
    try {
        const data = await sincronizarPreventivosConFirestore(true);
        if (data) {
            broadcastSSE('preventivos_updated', {
                count: data.preventivos.length,
                stats: data.stats,
                timestamp: data.timestamp
            });
            return res.json({ success: true, message: 'Preventivos sincronizados exitosamente con Diésel Firestore en tiempo real', data });
        } else {
            return res.status(500).json({ success: false, error: 'No se pudo sincronizar con Firestore' });
        }
    } catch(e) {
        return res.status(500).json({ success: false, error: e.message });
    }
});

// --- CLASIFICACIÓN DE PROCEDIMIENTO Y TALLER EXTERNO ---
app.post('/api/unidad/:id/clasificar-procedimiento', (req, res) => {
    const id = String(req.params.id).trim();
    const { tipo_procedimiento, proveedor_externo, factura_externa, costo_externo, es_rescate } = req.body || {};
    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let u = unidades.find(x => String(x.id).trim() === id);
    let esArchivada = false;
    if (!u) {
        u = archivadas.find(x => String(x.id).trim() === id);
        esArchivada = true;
    }
    if (!u) return res.status(404).json({ error: 'Unidad no encontrada' });

    if (tipo_procedimiento) u.tipo_procedimiento = tipo_procedimiento;
    if (proveedor_externo !== undefined) u.proveedor_externo = String(proveedor_externo || '').trim();
    if (factura_externa !== undefined) u.factura_externa = String(factura_externa || '').trim();
    if (costo_externo !== undefined) u.costo_externo = Number(costo_externo) || 0;
    if (es_rescate !== undefined) u.es_rescate = Boolean(es_rescate);

    u.costo = (Number(u.costo_mano_obra) || 0) + (Number(u.costo_externo) || 0) + (Number(u.costo_refacciones) || 0);

    if (!Array.isArray(u.historial)) u.historial = [];
    u.historial.unshift({
        fecha: getMxDateSlash() + ' ' + getMxTimeStr(new Date(), false),
        evento: `Procedimiento actualizado a: ${(u.tipo_procedimiento || 'General').toUpperCase()}${u.proveedor_externo ? ` (Proveedor: ${u.proveedor_externo})` : ''}`,
        tipo: 'clasificacion_procedimiento',
        autor: 'Gerencia'
    });

    if (esArchivada) saveUnidadesArchivadas(archivadas);
    else saveUnidades(unidades, 'Clasificación Procedimiento');

    broadcastSSE('unidad_updated', { unidad: u });
    res.json({ success: true, unidad: u });
});

// --- CLASIFICACIÓN DE PIEZA INDIVIDUAL (PREVENTIVO VS CORRECTIVO) ---
app.post('/api/unidad/:id/clasificar-pieza', (req, res) => {
    const id = String(req.params.id).trim();
    const { pieza_id, tipo_trabajo } = req.body || {};
    if (!tipo_trabajo || (tipo_trabajo !== 'preventivo' && tipo_trabajo !== 'correctivo')) {
        return res.status(400).json({ error: 'tipo_trabajo debe ser "preventivo" o "correctivo"' });
    }

    let unidades = getUnidades();
    let archivadas = getUnidadesArchivadas();
    let u = unidades.find(x => String(x.id).trim() === id);
    let esArchivada = false;
    if (!u) {
        u = archivadas.find(x => String(x.id).trim() === id);
        esArchivada = true;
    }
    if (!u) return res.status(404).json({ error: 'Unidad no encontrada' });

    const pz = (u.piezas || []).find(p => String(p.id).trim() === String(pieza_id).trim() || String(p.id_item).trim() === String(pieza_id).trim());
    if (!pz) return res.status(404).json({ error: 'Pieza no encontrada en la unidad' });

    pz.tipo_trabajo = tipo_trabajo;

    let cPrev = 0, cCorr = 0;
    (u.piezas || []).forEach(p => {
        const cost = Math.round((Number(p.costo_total) || (Number(p.cantidad || 1) * Number(p.precio_unitario || 0))) * 100) / 100;
        if (p.tipo_trabajo === 'preventivo') cPrev = Math.round((cPrev + cost) * 100) / 100;
        else cCorr = Math.round((cCorr + cost) * 100) / 100;
    });
    u.costo_preventivo = cPrev;
    u.costo_correctivo = cCorr;
    u.costo_refacciones = Math.round((cPrev + cCorr) * 100) / 100;
    u.costo = Math.round(((Number(u.costo_mano_obra) || 0) + (Number(u.costo_externo) || 0) + u.costo_refacciones) * 100) / 100;

    if (!Array.isArray(u.historial)) u.historial = [];
    u.historial.unshift({
        fecha: getMxDateSlash() + ' ' + getMxTimeStr(new Date(), false),
        evento: `Refacción "${pz.descripcion}" reclasificada como ${tipo_trabajo.toUpperCase()}`,
        tipo: 'clasificacion_pieza',
        autor: 'Gerencia'
    });

    if (esArchivada) saveUnidadesArchivadas(archivadas);
    else saveUnidades(unidades, 'Clasificación Pieza');

    broadcastSSE('unidad_updated', { unidad: u });
    res.json({ success: true, unidad: u, pieza: pz });
});

// --- REPORTE EJECUTIVO GERENCIAL CONSOLIDADO (PREVENTIVOS VS CORRECTIVOS VS RESCATE VS EXTERNO) ---
app.get('/api/reportes/gerencial', (req, res) => {
    const unidades = getUnidades();
    const archivadas = getUnidadesArchivadas();
    const remolques = getRemolques();
    const almMovsGer = (getAlmacenData() || {}).movimientos || [];
    const filtroSucursal = req.query.sucursal ? String(req.query.sucursal).trim() : 'TODAS';
    const filtroDesde = req.query.desde ? normalizarFechaISO_Gasto(req.query.desde) : '';
    const filtroHasta = req.query.hasta ? normalizarFechaISO_Gasto(req.query.hasta) : '';
    const tieneFiltroFecha = Boolean(filtroDesde || filtroHasta);

    const matchSuc = (s) => (!filtroSucursal || filtroSucursal.toUpperCase() === 'TODAS')
        ? true
        : String(s || 'Apodaca').toLowerCase().includes(filtroSucursal.toLowerCase());
    const matchFecha = (fRaw) => {
        if (!tieneFiltroFecha) return true;
        const iso = normalizarFechaISO_Gasto(fRaw);
        if (!iso) return false;
        if (filtroDesde && iso < filtroDesde) return false;
        if (filtroHasta && iso > filtroHasta) return false;
        return true;
    };

    const getFechaGerencialUnidad = (u, calcT) => {
        let fRaw = u.fecha_listo || u.fecha_salida || u.fecha_liberacion || u.fecha_archivo || u.fecha_refaccion || u.fecha_ingreso || u.estadoTimestamp || '';
        if (!fRaw && u.folio_almacen) {
            const mv = almMovsGer.find(m => !m.anulado && String(m.folio || '').trim() === String(u.folio_almacen).trim() && m.fecha);
            if (mv) fRaw = mv.fecha;
        }
        if (!fRaw && Array.isArray(u.historial) && u.historial.length > 0) {
            fRaw = u.historial[0].timestamp_iso || u.historial[0].fecha || '';
        }
        if (!fRaw && calcT) fRaw = calcT.terminada ? (calcT.fecha_fin_iso || calcT.fecha_ingreso_iso || '') : (calcT.fecha_ingreso_iso || '');
        return fRaw;
    };

    const rescates = (getRescates() || []).filter(r => {
        if (String(r.unidad).trim() === '75') return false;
        if (!matchSuc(r.sucursal)) return false;
        return matchFecha(r.fecha || r.timestamp);
    });
    const serviciosExternosTodos = obtenerServiciosExternosAlmacen();
    const seenServExtIdsGer = new Set(serviciosExternosTodos.map(s => String(s.id || '').trim()).filter(Boolean));
    const serviciosExternos = serviciosExternosTodos.filter(ext => {
        if (!matchSuc(ext.sucursal || 'Apodaca')) return false;
        return matchFecha(ext.fecha);
    });

    const todasRaw = [...unidades, ...archivadas, ...remolques].filter(u => {
        if (u.estado === 'considerar') return false;
        return matchSuc(u.sucursal);
    });

    const todas = [];
    const tiemposCache = new Map();
    const seenMovIdsGer = new Set();
    todasRaw.forEach(u => {
        const calcTiempo = calcularTiemposReparacionItem(u, almMovsGer);
        const fUnitRaw = getFechaGerencialUnidad(u, calcTiempo);
        const gPer = calcularGastosUnidadPeriodo(u, almMovsGer, filtroDesde, filtroHasta, seenServExtIdsGer, seenMovIdsGer);
        const enRangoActividad = tieneFiltroFecha ? (gPer.tieneActividad || gPer.total > 0) : true;
        if (!enRangoActividad) return;
        todas.push(u);
        tiemposCache.set(u, { calcTiempo, fUnitRaw, gPer });
    });

    let gastoPreventivoTotal = 0;
    let gastoCorrectivoTotal = 0;
    let gastoRescateTotal = 0;
    let gastoExternoTotal = 0;
    let gastoTotal = 0;

    const conteo = {
        preventivo: 0,
        correctivo: 0,
        rescate: 0,
        externo: serviciosExternos.length,
        mixto: 0
    };

    const sistemasMap = {};
    const unidadesReporte = todas.map(u => {
        const cached = tiemposCache.get(u) || {};
        const gPer = cached.gPer || calcularGastosUnidadPeriodo(u, almMovsGer, filtroDesde, filtroHasta, seenServExtIdsGer, seenMovIdsGer);
        const cPrev = gPer.prev;
        const cCorr = gPer.corr;
        const cExt = gPer.ext;
        const cTotal = gPer.total;

        const proc = (cPrev > 0 && (cCorr + cExt) > 0)
            ? 'mixto'
            : (cPrev > 0 ? 'preventivo' : (u.tipo_procedimiento || 'correctivo'));
        if (conteo[proc] !== undefined) conteo[proc]++;

        gastoPreventivoTotal += cPrev;
        gastoCorrectivoTotal += cCorr;
        gastoExternoTotal += cExt;
        if (proc === 'rescate') gastoRescateTotal += cTotal;
        gastoTotal += cTotal;

        const sistema = clasificarSistemaMecanicoItem(u);
        if (!sistemasMap[sistema]) sistemasMap[sistema] = { conteo: 0, costo: 0 };
        sistemasMap[sistema].conteo++;
        sistemasMap[sistema].costo += cTotal;

        const calcTiempo = cached.calcTiempo || calcularTiemposReparacionItem(u, almMovsGer);
        const pzsFiltradas = (u.piezas || []).filter(p => {
            if (!tieneFiltroFecha) return true;
            const fPz = p.fecha_recepcion || p.fecha_instalacion || p.fecha_solicitud || cached.fUnitRaw || '';
            return matchFecha(fPz);
        });

        return {
            id: u.id,
            sucursal: u.sucursal || 'Apodaca',
            estado: u.estado || 'proceso',
            estado_label: u.archivada ? 'Liberada / Viaje' : (u.estado === 'listo' ? 'Lista' : (u.estado === 'mayor' ? 'Mtto. Mayor' : 'En Taller')),
            archivada: Boolean(u.archivada),
            es_remolque: Boolean(u.es_remolque),
            reporte: u.reporte || u.defecto || '',
            tipo_procedimiento: proc,
            categoriaFalla: sistema,
            folio_almacen: u.folio_almacen || '--',
            defecto: u.defecto || u.reporte || 'Mantenimiento',
            proveedor_externo: u.proveedor_externo || '',
            factura_externa: u.factura_externa || '',
            costo_preventivo: cPrev,
            costo_correctivo: cCorr,
            costo_externo: cExt,
            costo_total: cTotal,
            total_piezas: pzsFiltradas.length,
            piezas: pzsFiltradas.map(p => ({
                numero_parte: p.numero_parte || '--',
                descripcion: p.descripcion || 'Refacción',
                cantidad: p.cantidad || 1,
                precio_unitario: p.precio_unitario || 0,
                costo_total: p.costo_total || ((p.cantidad || 1) * (p.precio_unitario || 0)),
                tipo_trabajo: p.tipo_trabajo || 'correctivo',
                estado: p.estado || '',
                solicitar_oc: Boolean(p.solicitar_oc)
            })),
            fecha_filtro_iso: normalizarFechaISO_Gasto(gPer.fechaRef || cached.fUnitRaw || ''),
            fecha_ingreso: u.fechaRefaccion || u.fecha_ingreso || (u.historial && u.historial.length ? u.historial[u.historial.length - 1].fecha : '--'),
            fecha_liberacion: u.fecha_liberacion || (u.archivada ? u.fecha_archivo : '--'),
            fecha_ingreso_iso: calcTiempo ? calcTiempo.fecha_ingreso_iso : null,
            fecha_listo_iso: (calcTiempo && calcTiempo.terminada) ? calcTiempo.fecha_fin_iso : null,
            duracion_horas: calcTiempo ? calcTiempo.horas : null,
            duracion_texto: calcTiempo ? calcTiempo.duracion_texto : 'Sin registro',
            en_curso: calcTiempo ? calcTiempo.en_curso : true
        };
    });

    // Incluir salidas directas de Almacén del periodo no ligadas a u.piezas
    almMovsGer.forEach(m => {
        if (!m || m.anulado || m.es_servicio) return;
        const tm = String(m.tipo_movimiento || m.tipo || '').toUpperCase();
        if (tm !== 'SALIDA' && tm !== 'S' && tm !== 'E/S') return;
        const mId = String(m.id || '').trim();
        if (mId && seenMovIdsGer.has(mId)) return;
        if (!matchSuc(m.sucursal || m.almacen || 'Apodaca')) return;
        if (!matchFecha(m.fecha || m.timestamp)) return;
        const monto = Number(m.costo_total) || (Number(m.costo_unitario || 0) * Number(m.cantidad || 1)) || 0;
        if (monto <= 0) return;
        const esPrevM = esPiezaPreventivaAlmacen(m);
        if (esPrevM) gastoPreventivoTotal += monto;
        else gastoCorrectivoTotal += monto;
        gastoTotal += monto;
    });

    const tiemposReparacion = construirResumenTiemposReparacion(todas, almMovsGer);

    // Sumar Servicios Externos registrados en Almacén
    serviciosExternos.forEach(ext => {
        gastoExternoTotal += ext.subtotal;
        gastoTotal += ext.subtotal;
        const sisExt = clasificarSistemaMecanicoItem({ defecto: ext.descripcion, reporte: ext.notas });
        if (!sistemasMap[sisExt]) sistemasMap[sisExt] = { conteo: 0, costo: 0 };
        sistemasMap[sisExt].conteo++;
        sistemasMap[sisExt].costo += ext.subtotal;
    });

    // Sumar Rescates Carreteros reales si no están ya sumados como procedimiento rescate
    const totalRescatesJson = rescates.reduce((s, r) => s + (Number(r.costo_real || r.costo || r.costo_estimado) || 0), 0);
    if (totalRescatesJson > gastoRescateTotal) {
        gastoTotal += (totalRescatesJson - gastoRescateTotal);
        gastoRescateTotal = totalRescatesJson;
    }
    conteo.rescate = Math.max(conteo.rescate, rescates.length);

    const activasEnPeriodo = todas.filter(u => !u.archivada).length;
    const liberadasEnPeriodo = todas.filter(u => u.archivada).length;

    res.json({
        success: true,
        fecha_generacion: new Date().toISOString(),
        periodo: {
            desde: filtroDesde || null,
            hasta: filtroHasta || null,
            sucursal: filtroSucursal || 'TODAS',
            filtrado_por_fecha: tieneFiltroFecha
        },
        kpis: {
            gasto_total: Number(gastoTotal.toFixed(2)),
            gasto_preventivo_total: Number(gastoPreventivoTotal.toFixed(2)),
            gasto_correctivo_total: Number(gastoCorrectivoTotal.toFixed(2)),
            gasto_rescate_total: Number(gastoRescateTotal.toFixed(2)),
            gasto_externo_total: Number(gastoExternoTotal.toFixed(2)),
            porcentaje_preventivo: gastoTotal > 0 ? Math.round((gastoPreventivoTotal / gastoTotal) * 100) : 0,
            porcentaje_correctivo: gastoTotal > 0 ? Math.round((gastoCorrectivoTotal / gastoTotal) * 100) : 0,
            total_unidades: todas.length,
            unidades_activas: activasEnPeriodo,
            remolques_activos: remolques.length,
            unidades_liberadas: liberadasEnPeriodo,
            conteo_por_tipo: conteo
        },
        sistemas_falla: sistemasMap,
        tiempos_reparacion: tiemposReparacion,
        servicios_externos: serviciosExternos,
        rescates_periodo: rescates,
        unidades: unidadesReporte
    });
});

// =========================================================================
// REPORTE SEMANAL Y MENSUAL DE GASTOS DE TALLER (GERENCIAL + MULTIPROVEEDOR)
// =========================================================================
const TARGETS_MENSUALES_GASTOS = {
    PREVENTIVO: 126936.51,
    CORRECTIVO: 514286.08,
    RESCATE: 126521.44
};
const METAS_GASTOS_FILE = path.join(__dirname, 'taller_gastos_metas.json');
let cacheMetasGastos = null;

function normalizarMetasGastosObj(raw = {}) {
    const modo = raw.modo === 'global' ? 'global' : 'categoria';
    const mIn = raw.mensual || raw;
    const prevM = Math.max(0, Number(mIn.PREVENTIVO ?? TARGETS_MENSUALES_GASTOS.PREVENTIVO) || 0);
    const corrM = Math.max(0, Number(mIn.CORRECTIVO ?? TARGETS_MENSUALES_GASTOS.CORRECTIVO) || 0);
    const rescM = Math.max(0, Number(mIn.RESCATE ?? TARGETS_MENSUALES_GASTOS.RESCATE) || 0);
    const totalMInput = Number(mIn.TOTAL);
    const totalM = (modo === 'global' && Number.isFinite(totalMInput) && totalMInput >= 0)
        ? totalMInput
        : (prevM + corrM + rescM);

    const sIn = raw.semanal || {};
    const prevS = Math.max(0, Number(sIn.PREVENTIVO ?? (prevM / 4.3333)) || 0);
    const corrS = Math.max(0, Number(sIn.CORRECTIVO ?? (corrM / 4.3333)) || 0);
    const rescS = Math.max(0, Number(sIn.RESCATE ?? (rescM / 4.3333)) || 0);
    const totalSInput = Number(sIn.TOTAL);
    const totalS = (modo === 'global' && Number.isFinite(totalSInput) && totalSInput >= 0)
        ? totalSInput
        : (modo === 'global' ? Number((totalM / 4.3333).toFixed(2)) : (prevS + corrS + rescS));

    return {
        modo,
        mensual: {
            PREVENTIVO: Number(prevM.toFixed(2)),
            CORRECTIVO: Number(corrM.toFixed(2)),
            RESCATE: Number(rescM.toFixed(2)),
            TOTAL: Number(totalM.toFixed(2))
        },
        semanal: {
            PREVENTIVO: Number(prevS.toFixed(2)),
            CORRECTIVO: Number(corrS.toFixed(2)),
            RESCATE: Number(rescS.toFixed(2)),
            TOTAL: Number(totalS.toFixed(2))
        },
        updated_at: raw.updated_at || null,
        updated_by: raw.updated_by || 'Sistema'
    };
}

async function obtenerMetasGastos() {
    if (cacheMetasGastos) return cacheMetasGastos;
    if (dbERP && typeof dbERP.isPostgresAvailable === 'function' && dbERP.isPostgresAvailable() && dbERP.pool) {
        try {
            const q = await dbERP.pool.query("SELECT valor FROM diesel_config WHERE clave = 'taller_gastos_metas' LIMIT 1");
            if (q.rows && q.rows[0] && q.rows[0].valor) {
                cacheMetasGastos = normalizarMetasGastosObj(q.rows[0].valor);
                try { fs.writeFileSync(METAS_GASTOS_FILE, JSON.stringify(cacheMetasGastos, null, 2)); } catch {}
                return cacheMetasGastos;
            }
        } catch (e) {
            console.warn('[Metas PG read warn]:', e.message);
        }
    }
    try {
        if (fs.existsSync(METAS_GASTOS_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(METAS_GASTOS_FILE, 'utf8'));
            cacheMetasGastos = normalizarMetasGastosObj(parsed);
            return cacheMetasGastos;
        }
    } catch {}
    cacheMetasGastos = normalizarMetasGastosObj({});
    return cacheMetasGastos;
}

async function guardarMetasGastos(nuevaMetaRaw = {}) {
    const norm = normalizarMetasGastosObj({
        ...nuevaMetaRaw,
        updated_at: new Date().toISOString()
    });
    cacheMetasGastos = norm;
    try { fs.writeFileSync(METAS_GASTOS_FILE, JSON.stringify(norm, null, 2)); } catch {}
    if (dbERP && typeof dbERP.isPostgresAvailable === 'function' && dbERP.isPostgresAvailable() && dbERP.pool) {
        try {
            await dbERP.pool.query(
                `INSERT INTO diesel_config (clave, valor, updated_at)
                 VALUES ('taller_gastos_metas', $1::jsonb, CURRENT_TIMESTAMP)
                 ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, updated_at = CURRENT_TIMESTAMP`,
                [JSON.stringify(norm)]
            );
        } catch (e) {
            console.warn('[Metas PG save warn]:', e.message);
        }
    }
    return norm;
}
const MESES_ORDER_MAP = {
    ENERO: '01', FEBRERO: '02', MARZO: '03', ABRIL: '04', MAYO: '05', JUNIO: '06',
    JULIO: '07', AGOSTO: '08', SEPTIEMBRE: '09', OCTUBRE: '10', NOVIEMBRE: '11', DICIEMBRE: '12'
};
const NUM_TO_MES_NOMBRE = {
    '01': 'ENERO', '02': 'FEBRERO', '03': 'MARZO', '04': 'ABRIL', '05': 'MAYO', '06': 'JUNIO',
    '07': 'JULIO', '08': 'AGOSTO', '09': 'SEPTIEMBRE', '10': 'OCTUBRE', '11': 'NOVIEMBRE', '12': 'DICIEMBRE'
};

function normalizarFechaISO_Gasto(raw) {
    if (!raw) return '';
    const s = String(raw).trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
        const parsedIso = new Date(s);
        if (!isNaN(parsedIso.getTime())) return getMxDateISO(parsedIso);
    }
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    const slashMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (slashMatch) {
        let p1 = parseInt(slashMatch[1], 10);
        let p2 = parseInt(slashMatch[2], 10);
        let yy = parseInt(slashMatch[3], 10);
        if (yy < 100) yy += 2000;
        // DD/MM/YYYY en fechas de sistema MX (salvo si p2 > 12 -> MM/DD/YYYY)
        let dd = p1, mm = p2;
        if (p2 > 12 && p1 <= 12) { mm = p1; dd = p2; }
        return `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
    }
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) return getMxDateISO(parsed);
    return '';
}

function getSemanaOperativaLunSab(fechaISO) {
    if (!fechaISO || !/^\d{4}-\d{2}-\d{2}$/.test(fechaISO)) {
        return { key: 'SIN-SEM', num: 0, label: 'Sin Semana', rango: '' };
    }
    const d = new Date(`${fechaISO}T12:00:00`);
    if (isNaN(d.getTime())) {
        return { key: 'SIN-SEM', num: 0, label: 'Sin Semana', rango: '' };
    }
    const dow = d.getDay(); // 0=Dom, 1=Lun .. 6=Sab
    const diffToMon = dow === 0 ? -6 : (1 - dow);
    const mon = new Date(d);
    mon.setDate(d.getDate() + diffToMon);
    const sat = new Date(mon);
    sat.setDate(mon.getDate() + 5);

    const fmt = (dt) => `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const monISO = `${mon.getFullYear()}-${String(mon.getMonth() + 1).padStart(2, '0')}-${String(mon.getDate()).padStart(2, '0')}`;
    const firstDayMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    const firstDow = firstDayMonth.getDay() === 0 ? 7 : firstDayMonth.getDay();
    const semMes = Math.ceil((d.getDate() + firstDow - 1) / 7);
    const rango = `${fmt(mon)} - ${fmt(sat)}`;
    return {
        key: monISO,
        num: semMes,
        rango,
        label: `Sem ${semMes} (${rango})`
    };
}

function normalizarListaProveedores(provsRaw, fallbackProv, fallbackFact, fallbackTotal) {
    const out = [];
    if (Array.isArray(provsRaw)) {
        provsRaw.forEach(p => {
            if (!p) return;
            const proveedor = String(p.proveedor || '').trim();
            const factura = String(p.factura || '').trim();
            const subtotal = Number(p.subtotal) || 0;
            if (proveedor || factura || subtotal > 0) {
                out.push({ proveedor: proveedor || 'Proveedor', factura, subtotal: Number(subtotal.toFixed(2)) });
            }
        });
    }
    if (out.length === 0 && (fallbackProv || fallbackFact || (Number(fallbackTotal) || 0) > 0)) {
        out.push({
            proveedor: String(fallbackProv || 'Taller / Almacen').trim(),
            factura: String(fallbackFact || '').trim(),
            subtotal: Number((Number(fallbackTotal) || 0).toFixed(2))
        });
    }
    return out.slice(0, 4);
}

function calcularDesgloseMontosGasto(r) {
    const tot = Number(r.total_sin_iva ?? r.total) || 0;
    const cat = String(r.categoria || 'CORRECTIVO').toUpperCase();
    let mPrev = Number(r.monto_preventivo);
    let mCorr = Number(r.monto_correctivo);
    let mResc = Number(r.monto_rescate);
    if (!Number.isFinite(mPrev) || !Number.isFinite(mCorr) || !Number.isFinite(mResc)) {
        if (cat === 'PREVENTIVO') { mPrev = tot; mCorr = 0; mResc = 0; }
        else if (cat === 'RESCATE') { mPrev = 0; mCorr = 0; mResc = tot; }
        else if (cat === 'MIXTO') { mPrev = Number((tot / 2).toFixed(2)); mCorr = Number((tot - mPrev).toFixed(2)); mResc = 0; }
        else { mPrev = 0; mCorr = tot; mResc = 0; }
    }
    return {
        total_sin_iva: Number(tot.toFixed(2)),
        iva: Number((tot * 0.16).toFixed(2)),
        total_con_iva: Number((tot * 1.16).toFixed(2)),
        monto_preventivo: Number(mPrev.toFixed(2)),
        monto_correctivo: Number(mCorr.toFixed(2)),
        monto_rescate: Number(mResc.toFixed(2))
    };
}

function resolverRangoFechasReporteGastos(query = {}) {
    const preset = String(query.preset || '').trim().toLowerCase();
    let desde = query.desde ? normalizarFechaISO_Gasto(query.desde) : '';
    let hasta = query.hasta ? normalizarFechaISO_Gasto(query.hasta) : '';
    const ahora = new Date();
    const hoyISO = getMxDateISO(ahora);
    const hoyMid = new Date(`${hoyISO}T12:00:00`);

    if (preset === 'hoy') {
        desde = hoyISO; hasta = hoyISO;
    } else if (preset === 'ayer') {
        const dAyer = new Date(hoyMid); dAyer.setDate(hoyMid.getDate() - 1);
        const aIso = getMxDateISO(dAyer);
        desde = aIso; hasta = aIso;
    } else if (preset === 'semana') {
        const dow = hoyMid.getDay();
        const diffLun = dow === 0 ? -6 : (1 - dow);
        const lun = new Date(hoyMid); lun.setDate(hoyMid.getDate() + diffLun);
        const sab = new Date(lun); sab.setDate(lun.getDate() + (dow === 0 ? 6 : 5));
        desde = getMxDateISO(lun); hasta = getMxDateISO(sab);
    } else if (preset === 'semana_anterior' || preset === 'semana_pasada') {
        const dow = hoyMid.getDay();
        const diffLun = dow === 0 ? -6 : (1 - dow);
        const lun = new Date(hoyMid); lun.setDate(hoyMid.getDate() + diffLun - 7);
        const sab = new Date(lun); sab.setDate(lun.getDate() + 5);
        desde = getMxDateISO(lun); hasta = getMxDateISO(sab);
    } else if (preset === 'mes') {
        const ini = new Date(hoyMid.getFullYear(), hoyMid.getMonth(), 1);
        const fin = new Date(hoyMid.getFullYear(), hoyMid.getMonth() + 1, 0);
        desde = getMxDateISO(ini); hasta = getMxDateISO(fin);
    } else if (preset === 'mes_anterior' || preset === 'mes_pasado') {
        const ini = new Date(hoyMid.getFullYear(), hoyMid.getMonth() - 1, 1);
        const fin = new Date(hoyMid.getFullYear(), hoyMid.getMonth(), 0);
        desde = getMxDateISO(ini); hasta = getMxDateISO(fin);
    } else if (preset === 'anio') {
        const y = query.anio ? String(query.anio).trim() : hoyISO.slice(0, 4);
        desde = `${y}-01-01`; hasta = `${y}-12-31`;
    } else if (preset === 'todo') {
        desde = ''; hasta = '';
    }

    if (desde && hasta && desde > hasta) {
        const tmp = desde; desde = hasta; hasta = tmp;
    }

    let dias = 0;
    if (desde && hasta) {
        const msA = Date.parse(`${desde}T12:00:00`);
        const msB = Date.parse(`${hasta}T12:00:00`);
        if (Number.isFinite(msA) && Number.isFinite(msB)) {
            dias = Math.max(1, Math.round((msB - msA) / 86400000) + 1);
        }
    }
    return {
        preset: preset || (desde || hasta ? 'personalizado' : 'todo'),
        desde,
        hasta,
        filtrado_por_fecha: Boolean(desde || hasta),
        dias
    };
}

async function construirReporteSemanalConsolidado(query = {}) {
    const filtroMes = String(query.mes || 'TODOS').trim().toUpperCase();
    const filtroSemana = String(query.semana || 'TODAS').trim();
    const filtroCategoria = String(query.categoria || 'TODAS').trim().toUpperCase();
    const filtroSucursal = String(query.sucursal || 'TODAS').trim();
    const rangoFechas = resolverRangoFechasReporteGastos(query);
    const metas = await obtenerMetasGastos();

    let manualYHistorico = [];
    if (dbERP && typeof dbERP.obtenerGastosSemanales === 'function') {
        manualYHistorico = await dbERP.obtenerGastosSemanales();
    }

    const todosRegistros = [];
    const foliosManualDic = new Set();
    const unidadFechaPrevManual = new Set();
    const idsOverride = new Set();

    (manualYHistorico || []).forEach(g => {
        const fechaISO = normalizarFechaISO_Gasto(g.fecha) || '';
        const mes = String(g.mes || (fechaISO ? NUM_TO_MES_NOMBRE[fechaISO.slice(5, 7)] : '') || '').toUpperCase();
        const anio = fechaISO ? fechaISO.slice(0, 4) : '2026';
        const mesKey = `${anio}-${MESES_ORDER_MAP[mes] || (fechaISO ? fechaISO.slice(5, 7) : '00')}`;
        const semOp = getSemanaOperativaLunSab(fechaISO);
        const provs = normalizarListaProveedores(g.proveedores, g.proveedor, g.factura, g.total);
        const sumProvs = provs.reduce((s, p) => s + (Number(p.subtotal) || 0), 0);
        const total = Number(g.total) > 0 ? Number(Number(g.total).toFixed(2)) : Number(sumProvs.toFixed(2));
        const item = {
            ...g,
            id: String(g.id),
            categoria: String(g.categoria || 'CORRECTIVO').toUpperCase(),
            mes,
            mes_key: mesKey,
            anio,
            fecha: fechaISO || g.fecha || '',
            semana_num: Number(g.semana_num) || semOp.num || 0,
            semana_rango: g.semana_rango || semOp.rango,
            semana_key: semOp.key !== 'SIN-SEM' ? semOp.key : `${mesKey}-S${Number(g.semana_num) || 1}`,
            semana_label: semOp.rango ? `Sem ${Number(g.semana_num) || semOp.num} (${semOp.rango})` : (`Sem ${Number(g.semana_num) || 1}`),
            proveedores: provs,
            total,
            editable: true
        };
        todosRegistros.push(item);
        if (g.origen_ref_id) idsOverride.add(String(g.origen_ref_id));
        if (mesKey >= '2026-12') {
            if (item.folio) foliosManualDic.add(String(item.folio).trim().toUpperCase());
            if (item.categoria === 'PREVENTIVO' && item.economico && item.fecha) {
                unidadFechaPrevManual.add(`${String(item.economico).trim().toUpperCase()}|${item.fecha}`);
            }
        }
    });

    // Feed automático en tiempo real a partir de Diciembre 2026 (>= 2026-12-01)
    const unidadesActivas = getUnidades();
    const unidadesArch = getUnidadesArchivadas();
    const remolques = getRemolques();
    const rescates = (getRescates() || []).filter(r => String(r.unidad).trim() !== '75');
    const serviciosExt = obtenerServiciosExternosAlmacen();
    const prevBitacora = getBitacoraPreventivos() || [];

    const todasTaller = [...unidadesActivas, ...unidadesArch, ...remolques];
    const almMovsSem = (getAlmacenData() || {}).movimientos || [];
    const almIdxSem = buildAlmacenMovIndex(almMovsSem);
    const foliosVivosDic = new Set(foliosManualDic);
    const unidadFechaPrevVivos = new Set(unidadFechaPrevManual);
    const unidadPrevFechasList = [];
    const normUniKey = (idRaw) => {
        const s = String(idRaw || '').trim().toUpperCase();
        return /^\d+$/.test(s) ? String(parseInt(s, 10)) : s;
    };
    const isDentro4DiasPrev = (uniRaw, fechaISO) => {
        const nk = normUniKey(uniRaw);
        const ms = Date.parse(`${fechaISO}T12:00:00`);
        if (!Number.isFinite(ms)) return false;
        return unidadPrevFechasList.some(x => x.u === nk && Math.abs(x.ms - ms) <= 4 * 86400000);
    };
    let seqCorr = 1, seqPrev = 1, seqResc = 1;
    const seenServExtIdsSem = new Set((serviciosExt || []).map(s => String(s.id || '').trim()).filter(Boolean));
    const seenMovIdsSem = new Set();

    todasTaller.forEach(u => {
        if (!u || !u.id) return;
        if (u.estado === 'considerar') return;
        const pzsRaw = Array.isArray(u.piezas) ? u.piezas : [];
        pzsRaw.forEach(pz => { if (pz && pz.id) seenMovIdsSem.add(String(pz.id).trim()); });

        const folioClean = String(u.folio_almacen || '').trim();
        if (folioClean && foliosManualDic.has(folioClean.toUpperCase())) return;

        let fechaCardRaw = u.fecha_listo || u.fecha_salida || u.fecha_ingreso || u.estadoTimestamp || '';
        if (!fechaCardRaw && folioClean) {
            const movF = almMovsSem.find(m => !m.anulado && String(m.folio || '').trim() === folioClean && m.fecha);
            if (movF) fechaCardRaw = movF.fecha;
        }
        if (!fechaCardRaw && Array.isArray(u.historial) && u.historial.length > 0) {
            fechaCardRaw = u.historial[0].timestamp_iso || u.historial[0].fecha || '';
        }
        const fechaCardISO = normalizarFechaISO_Gasto(fechaCardRaw);
        const statusStr = u.archivada ? 'listo' : (u.estado === 'listo' ? 'listo' : (u.estado === 'mayor' ? 'mayor' : 'proceso'));

        if (pzsRaw.length > 0) {
            // Agrupar por fecha real de cada refacción (>= 2026-12-01) para no traer piezas de noviembre
            const porFechaMap = new Map();
            pzsRaw.forEach(pz => {
                if (!pz) return;
                if (pz.id && seenServExtIdsSem.has(String(pz.id).trim())) return;
                const resPz = resolverMontoPiezaDesdeAlmacen(pz, almIdxSem);
                if (resPz.skip || resPz.monto <= 0) return;
                const fPzISO = normalizarFechaISO_Gasto(pz.fecha_recepcion || pz.fecha_instalacion || pz.fecha_solicitud || fechaCardRaw);
                if (!fPzISO || fPzISO < '2026-12-01') return;
                const montoPz = resPz.monto;

                if (!porFechaMap.has(fPzISO)) porFechaMap.set(fPzISO, { prev: 0, corr: 0, pzs: [] });
                const grp = porFechaMap.get(fPzISO);
                const esPrevPz = esPiezaPreventivaAlmacen(pz, u);
                if (esPrevPz) grp.prev += montoPz;
                else grp.corr += montoPz;
                grp.pzs.push({
                    descripcion: pz.descripcion || pz.numero_parte || 'Refacción',
                    numero_parte: pz.numero_parte || '',
                    cantidad: resPz.cantidad,
                    precio_unitario: resPz.precioUnit,
                    costo_total: montoPz,
                    tipo_trabajo: esPrevPz ? 'preventivo' : 'correctivo',
                    fecha_recepcion: fPzISO
                });
            });

            // Si además tiene costo_externo en tarjeta con fecha >= Dic
            const cExtCard = Number(u.costo_externo) || 0;
            if (cExtCard > 0 && fechaCardISO && fechaCardISO >= '2026-12-01') {
                if (!porFechaMap.has(fechaCardISO)) porFechaMap.set(fechaCardISO, { prev: 0, corr: 0, pzs: [] });
                porFechaMap.get(fechaCardISO).corr += cExtCard;
            }

            if (porFechaMap.size === 0) return;
            if (folioClean) foliosVivosDic.add(folioClean.toUpperCase());

            for (const [fDiaISO, grp] of porFechaMap.entries()) {
                const liveId = `LIVE-TALLER-${String(u.id).trim()}-${fDiaISO}`;
                if (idsOverride.has(liveId)) continue;
                const mPrevU = Number(grp.prev.toFixed(2));
                const mCorrU = Number(grp.corr.toFixed(2));
                const totalDia = Number((mPrevU + mCorrU).toFixed(2));
                const proc = (mPrevU > 0 && mCorrU > 0) ? 'mixto' : (mPrevU > 0 ? 'preventivo' : (String(u.tipo_procedimiento || 'correctivo').toLowerCase()));
                const catPrincipal = proc === 'mixto' ? 'MIXTO' : (proc === 'preventivo' ? 'PREVENTIVO' : (proc === 'rescate' ? 'RESCATE' : 'CORRECTIVO'));
                const mRescU = catPrincipal === 'RESCATE' ? totalDia : 0;

                const mes = NUM_TO_MES_NOMBRE[fDiaISO.slice(5, 7)] || 'DICIEMBRE';
                const anio = fDiaISO.slice(0, 4);
                const mesKey = `${anio}-${fDiaISO.slice(5, 7)}`;
                const semOp = getSemanaOperativaLunSab(fDiaISO);
                const txtTaller = `${u.defecto || ''} ${u.reporte || ''} ${u.notas || ''}`.toLowerCase();
                if (catPrincipal === 'PREVENTIVO' || catPrincipal === 'MIXTO' || /preventiv|cambio de aceite y filtro|mtto cambio/.test(txtTaller)) {
                    unidadFechaPrevVivos.add(`${normUniKey(u.id)}|${fDiaISO}`);
                    const msT = Date.parse(`${fDiaISO}T12:00:00`);
                    if (Number.isFinite(msT)) unidadPrevFechasList.push({ u: normUniKey(u.id), ms: msT });
                }

                const provsDia = normalizarListaProveedores(u.proveedores_detalle, '', '', 0);
                if (provsDia.length === 0) {
                    provsDia.push({ proveedor: 'inventario', factura: folioClean || '', subtotal: totalDia });
                }

                const refCode = catPrincipal === 'MIXTO'
                    ? `PC26-V${String(seqCorr++).padStart(2, '0')}`
                    : (catPrincipal === 'PREVENTIVO'
                        ? `PA26-V${String(seqPrev++).padStart(2, '0')}`
                        : (catPrincipal === 'RESCATE' ? `RC26-V${String(seqResc++).padStart(2, '0')}` : `CA26-V${String(seqCorr++).padStart(2, '0')}`));

                todosRegistros.push({
                    id: liveId,
                    categoria: catPrincipal,
                    ref: refCode,
                    mes,
                    mes_key: mesKey,
                    anio,
                    semana_num: semOp.num,
                    semana_rango: semOp.rango,
                    semana_key: semOp.key,
                    semana_label: semOp.label,
                    folio: folioClean,
                    fecha: fDiaISO,
                    economico: String(u.id),
                    operador: String(u.operador || u.reportado_por || ''),
                    tipo_servicio: proc === 'mixto' ? 'preventivo + correctivo' : (proc === 'preventivo' ? 'preventivo' : (proc === 'rescate' ? 'rescate larmont' : (u.proveedor_externo ? 'correctivo externo' : 'correctivo larmont'))),
                    status: statusStr,
                    fecha_compromiso: fDiaISO,
                    responsable: String(u.responsable || 'Taller'),
                    ubicacion: String(u.sucursal || 'Apodaca'),
                    proveedores: provsDia,
                    piezas: grp.pzs.map(p => p.descripcion).slice(0, 5).join(', '),
                    piezas_detalle: grp.pzs,
                    cantidad: grp.pzs.length || 1,
                    total: totalDia,
                    monto_preventivo: mPrevU,
                    monto_correctivo: mCorrU,
                    monto_rescate: mRescU,
                    diagnostico: String(u.defecto || u.reporte || ''),
                    comentarios: String(u.notas || ''),
                    origen: 'live_taller',
                    editable: true
                });
            }
            return;
        }

        // Tarjeta sin array de piezas pero con costo directo
        const costoTotal = Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0, (Number(u.costo_preventivo) || 0) + (Number(u.costo_correctivo) || 0) + (Number(u.costo_externo) || 0));
        if (!fechaCardISO || fechaCardISO < '2026-12-01' || costoTotal <= 0) return;

        const liveId = `LIVE-TALLER-${String(u.id).trim()}-${u.folio_almacen || fechaCardISO}`;
        if (idsOverride.has(liveId)) return;
        if (folioClean) foliosVivosDic.add(folioClean.toUpperCase());

        const mes = NUM_TO_MES_NOMBRE[fechaCardISO.slice(5, 7)] || 'DICIEMBRE';
        const anio = fechaCardISO.slice(0, 4);
        const mesKey = `${anio}-${fechaCardISO.slice(5, 7)}`;
        const semOp = getSemanaOperativaLunSab(fechaCardISO);

        let provsBase = normalizarListaProveedores(u.proveedores_detalle, '', '', 0);
        if (provsBase.length === 0) {
            provsBase.push({ proveedor: u.proveedor_externo || 'inventario', factura: folioClean || u.factura_externa || '', subtotal: Number(costoTotal.toFixed(2)) });
        }

        const cPrev = Number(u.costo_preventivo) || 0;
        const cCorr = Number(u.costo_correctivo) || 0;
        const cExt = Number(u.costo_externo) || 0;
        const procRaw = String(u.tipo_procedimiento || ((cPrev > 0 && cCorr > 0) ? 'mixto' : (cPrev > 0 ? 'preventivo' : 'correctivo'))).toLowerCase();
        const proc = (cPrev > 0 && (cCorr + cExt) > 0) ? 'mixto' : procRaw;
        const catPrincipal = proc === 'mixto' ? 'MIXTO' : (proc === 'preventivo' ? 'PREVENTIVO' : (proc === 'rescate' ? 'RESCATE' : 'CORRECTIVO'));
        const totalFinal = Number(costoTotal.toFixed(2));
        let mPrevU = 0, mCorrU = 0, mRescU = 0;
        if (catPrincipal === 'MIXTO') { mPrevU = Number(cPrev.toFixed(2)); mCorrU = Number(Math.max(0, totalFinal - mPrevU).toFixed(2)); }
        else if (catPrincipal === 'PREVENTIVO') mPrevU = totalFinal;
        else if (catPrincipal === 'RESCATE') mRescU = totalFinal;
        else mCorrU = totalFinal;

        const refCode = catPrincipal === 'MIXTO' ? `PC26-V${String(seqCorr++).padStart(2, '0')}` : (catPrincipal === 'PREVENTIVO' ? `PA26-V${String(seqPrev++).padStart(2, '0')}` : (catPrincipal === 'RESCATE' ? `RC26-V${String(seqResc++).padStart(2, '0')}` : `CA26-V${String(seqCorr++).padStart(2, '0')}`));

        todosRegistros.push({
            id: liveId, categoria: catPrincipal, ref: refCode, mes, mes_key: mesKey, anio,
            semana_num: semOp.num, semana_rango: semOp.rango, semana_key: semOp.key, semana_label: semOp.label,
            folio: folioClean, fecha: fechaCardISO, economico: String(u.id), operador: String(u.operador || u.reportado_por || ''),
            tipo_servicio: proc === 'mixto' ? 'preventivo + correctivo' : proc, status: statusStr, fecha_compromiso: fechaCardISO,
            responsable: String(u.responsable || 'Taller'), ubicacion: String(u.sucursal || 'Apodaca'),
            proveedores: provsBase, piezas: '', piezas_detalle: [], cantidad: 1, total: totalFinal,
            monto_preventivo: mPrevU, monto_correctivo: mCorrU, monto_rescate: mRescU,
            diagnostico: String(u.defecto || u.reporte || ''), comentarios: String(u.notas || ''),
            origen: 'live_taller', editable: true
        });
    });

    // Salidas directas de Almacén (>= 2026-12-01) no ligadas a u.piezas
    const salidasDirectasMap = new Map();
    almMovsSem.forEach(m => {
        if (!m || m.anulado || m.es_servicio) return;
        const tm = String(m.tipo_movimiento || m.tipo || '').toUpperCase();
        if (tm !== 'SALIDA' && tm !== 'S' && tm !== 'E/S') return;
        const mId = String(m.id || '').trim();
        if (mId && seenMovIdsSem.has(mId)) return;
        const fIsoM = normalizarFechaISO_Gasto(m.fecha || m.timestamp);
        if (!fIsoM || fIsoM < '2026-12-01') return;
        const monto = Number(m.costo_total) || (Number(m.costo_unitario || 0) * Number(m.cantidad || 1)) || 0;
        if (monto <= 0) return;
        const uKey = String(m.unidad_camion || m.unidad || 'PATIO').trim();
        const folioM = String(m.folio || '').trim();
        if (folioM && foliosManualDic.has(folioM.toUpperCase())) return;
        const gKey = `${uKey}|${fIsoM}`;
        if (!salidasDirectasMap.has(gKey)) {
            salidasDirectasMap.set(gKey, { unidad: uKey, fecha: fIsoM, sucursal: m.sucursal || 'Apodaca', folio: folioM, solicitante: m.solicitante || 'Almacén', prev: 0, corr: 0, pzs: [] });
        }
        const grp = salidasDirectasMap.get(gKey);
        const esPrevM = esPiezaPreventivaAlmacen(m);
        if (esPrevM) grp.prev += monto; else grp.corr += monto;
        grp.pzs.push({
            descripcion: m.descripcion || m.numero_parte || 'Salida Almacén',
            numero_parte: m.numero_parte || '',
            cantidad: Number(m.cantidad) || 1,
            precio_unitario: Number(m.costo_unitario) || 0,
            costo_total: Number(monto.toFixed(2)),
            tipo_trabajo: esPrevM ? 'preventivo' : 'correctivo',
            fecha_recepcion: fIsoM
        });
    });
    for (const grp of salidasDirectasMap.values()) {
        const liveId = `LIVE-ALM-${grp.unidad}-${grp.fecha}`;
        if (idsOverride.has(liveId)) continue;
        const mPrevU = Number(grp.prev.toFixed(2));
        const mCorrU = Number(grp.corr.toFixed(2));
        const totU = Number((mPrevU + mCorrU).toFixed(2));
        if (mPrevU > 0) {
            unidadFechaPrevVivos.add(`${normUniKey(grp.unidad)}|${grp.fecha}`);
            const msA = Date.parse(`${grp.fecha}T12:00:00`);
            if (Number.isFinite(msA)) unidadPrevFechasList.push({ u: normUniKey(grp.unidad), ms: msA });
        }
        const catP = (mPrevU > 0 && mCorrU > 0) ? 'MIXTO' : (mPrevU > 0 ? 'PREVENTIVO' : 'CORRECTIVO');
        const mes = NUM_TO_MES_NOMBRE[grp.fecha.slice(5, 7)] || 'DICIEMBRE';
        const anio = grp.fecha.slice(0, 4);
        const semOp = getSemanaOperativaLunSab(grp.fecha);
        todosRegistros.push({
            id: liveId, categoria: catP, ref: `ALM-${String(seqCorr++).padStart(2, '0')}`,
            mes, mes_key: `${anio}-${grp.fecha.slice(5, 7)}`, anio,
            semana_num: semOp.num, semana_rango: semOp.rango, semana_key: semOp.key, semana_label: semOp.label,
            folio: grp.folio, fecha: grp.fecha, economico: grp.unidad, operador: grp.solicitante,
            tipo_servicio: catP === 'PREVENTIVO' ? 'preventivo' : 'correctivo almacén', status: 'listo', fecha_compromiso: grp.fecha,
            responsable: grp.solicitante, ubicacion: grp.sucursal,
            proveedores: [{ proveedor: 'inventario', factura: grp.folio, subtotal: totU }],
            piezas: grp.pzs.map(p => p.descripcion).slice(0, 5).join(', '), piezas_detalle: grp.pzs, cantidad: grp.pzs.length,
            total: totU, monto_preventivo: mPrevU, monto_correctivo: mCorrU, monto_rescate: 0,
            diagnostico: grp.pzs[0]?.descripcion || 'Despacho Almacén', comentarios: '', origen: 'live_taller', editable: true
        });
    }

    // Live Rescates Carreteros (>= 2026-12-01)
    rescates.forEach(r => {
        const fechaISO = normalizarFechaISO_Gasto(r.fecha || r.created_at || '');
        if (!fechaISO || fechaISO < '2026-12-01') return;
        const liveId = `LIVE-RESC-${String(r.id)}`;
        if (idsOverride.has(liveId)) return;
        const folioR = String(r.folio || '').trim();
        if (folioR && foliosVivosDic.has(folioR.toUpperCase())) return;

        const costoReal = Number(r.costo_real) || 0;
        const costoEst = Number(r.costo_estimado) || 0;
        let provsR = normalizarListaProveedores(r.proveedores_detalle, r.proveedor_externo || 'larmont', folioR, costoReal || costoEst);
        const totalR = Number(Math.max(costoReal, costoEst, provsR.reduce((s, p) => s + p.subtotal, 0)).toFixed(2));
        const mes = NUM_TO_MES_NOMBRE[fechaISO.slice(5, 7)] || 'DICIEMBRE';
        const anio = fechaISO.slice(0, 4);
        const semOp = getSemanaOperativaLunSab(fechaISO);

        todosRegistros.push({
            id: liveId,
            categoria: 'RESCATE',
            ref: folioR || `RC26-L${String(seqResc++).padStart(2, '0')}`,
            mes,
            mes_key: `${anio}-${fechaISO.slice(5, 7)}`,
            anio,
            semana_num: semOp.num,
            semana_rango: semOp.rango,
            semana_key: semOp.key,
            semana_label: semOp.label,
            folio: folioR,
            fecha: fechaISO,
            economico: String(r.unidad || ''),
            operador: String(r.operador || ''),
            tipo_servicio: r.proveedor_externo ? 'rescate proveedor' : 'rescate larmont',
            status: (r.estado === 'CONCLUIDO' || r.estatus === 'CONCLUIDO') ? 'listo' : 'proceso',
            fecha_compromiso: fechaISO,
            responsable: String(r.mecanico_asignado || 'Auxilio Móvil'),
            ubicacion: [r.sucursal, r.carretera, r.km ? `KM ${r.km}` : ''].filter(Boolean).join(' - '),
            proveedores: provsR,
            piezas: '',
            cantidad: 1,
            total: totalR,
            diagnostico: String(r.falla_reportada || r.tipo_falla || ''),
            comentarios: String(r.notas || ''),
            origen: 'live_rescates',
            editable: true
        });
    });

    // Live Servicios Externos de Almacén (>= 2026-12-01)
    (serviciosExt || []).forEach((s, idx) => {
        const fechaISO = normalizarFechaISO_Gasto(s.fecha || '');
        if (!fechaISO || fechaISO < '2026-12-01') return;
        const folioExt = String(s.folio || '').trim();
        if (folioExt && foliosManualDic.has(folioExt.toUpperCase())) return;
        const liveId = `LIVE-EXT-${String(s.id || idx)}`;
        if (idsOverride.has(liveId)) return;

        const totalExt = Number(s.subtotal || s.costo || s.costo_unitario || 0);
        const esRescExt = /rescate/i.test(`${s.descripcion || ''} ${s.notas || ''}`);
        const catExt = esRescExt ? 'RESCATE' : 'CORRECTIVO';
        const mes = NUM_TO_MES_NOMBRE[fechaISO.slice(5, 7)] || 'DICIEMBRE';
        const anio = fechaISO.slice(0, 4);
        const semOp = getSemanaOperativaLunSab(fechaISO);

        todosRegistros.push({
            id: liveId,
            categoria: catExt,
            ref: esRescExt ? `RC26-E${String(seqResc++).padStart(2, '0')}` : `CA26-E${String(seqCorr++).padStart(2, '0')}`,
            mes,
            mes_key: `${anio}-${fechaISO.slice(5, 7)}`,
            anio,
            semana_num: semOp.num,
            semana_rango: semOp.rango,
            semana_key: semOp.key,
            semana_label: semOp.label,
            folio: folioExt,
            fecha: fechaISO,
            economico: String(s.unidad || ''),
            operador: '',
            tipo_servicio: 'correctivo externo',
            status: 'listo',
            fecha_compromiso: fechaISO,
            responsable: 'Almacén / Compras',
            ubicacion: String(s.sucursal || 'Apodaca'),
            proveedores: [{ proveedor: String(s.proveedor || 'Proveedor Externo'), factura: folioExt, subtotal: Number(totalExt.toFixed(2)) }],
            piezas: String(s.descripcion || ''),
            cantidad: Number(s.cantidad) || 1,
            total: Number(totalExt.toFixed(2)),
            diagnostico: String(s.descripcion || 'Servicio Externo'),
            comentarios: String(s.notas || ''),
            origen: 'live_almacen_ext',
            editable: true
        });
    });

    // Bitácora Diésel (>= 2026-12-01): solo informativa en módulo Preventivos; costos financieros reales provienen 100% de Almacén para mantener homogeneidad entre reportes.

    const mapOrigenLabel = {
        excel_historico: 'Histórico Jul–Nov',
        live_taller: 'Tarjeta Taller',
        live_rescates: 'Rescate Carretero',
        live_almacen_ext: 'Almacén Externo',
        live_diesel_prev: 'Bitácora Diésel',
        manual_ui: 'Registro Manual'
    };

    // Normalizar campos de IVA y desglose por categoría en todos los registros
    const todosEnriquecidos = todosRegistros.map(r => {
        const d = calcularDesgloseMontosGasto(r);
        return {
            ...r,
            ...d,
            total: d.total_sin_iva,
            origen_label: mapOrigenLabel[r.origen] || 'Registro Taller'
        };
    });

    // Construir Resumen Histórico Mensual y Anual completo (manteniendo filtro sucursal si aplica)
    const baseSuc = (filtroSucursal && filtroSucursal !== 'TODAS')
        ? todosEnriquecidos.filter(r => String(r.ubicacion || '').toLowerCase().includes(filtroSucursal.toLowerCase()))
        : todosEnriquecidos;

    const metaMensualRef = metas.mensual;
    const metaSemanalRef = metas.semanal;

    const mapMes = new Map();
    const mapAnio = new Map();
    baseSuc.forEach(r => {
        const anio = String(r.anio || (r.fecha ? r.fecha.slice(0, 4) : '2026'));
        const mNombre = String(r.mes || (r.fecha ? NUM_TO_MES_NOMBRE[r.fecha.slice(5, 7)] : '') || 'DICIEMBRE').toUpperCase();
        const mNum = MESES_ORDER_MAP[mNombre] || (r.fecha ? r.fecha.slice(5, 7) : '12');
        const mesKey = `${anio}-${mNum}`;
        if (!mapMes.has(mesKey)) {
            mapMes.set(mesKey, {
                mes: mNombre,
                anio,
                mes_label: `${mNombre} ${anio}`,
                mes_key: mesKey,
                preventivo: 0, prev_count: 0,
                correctivo: 0, corr_count: 0,
                rescate: 0, resc_count: 0,
                mixto_count: 0,
                total: 0, total_con_iva: 0, unidades_total: 0
            });
        }
        const bm = mapMes.get(mesKey);
        bm.preventivo += r.monto_preventivo;
        bm.correctivo += r.monto_correctivo;
        bm.rescate += r.monto_rescate;
        bm.total += r.total_sin_iva;
        bm.total_con_iva += r.total_con_iva;
        bm.unidades_total++;
        if (r.categoria === 'MIXTO') { bm.mixto_count++; bm.prev_count++; bm.corr_count++; }
        else if (r.categoria === 'PREVENTIVO') bm.prev_count++;
        else if (r.categoria === 'RESCATE') bm.resc_count++;
        else bm.corr_count++;

        if (!mapAnio.has(anio)) {
            mapAnio.set(anio, {
                anio,
                preventivo: 0, correctivo: 0, rescate: 0, total: 0, total_con_iva: 0,
                registros: 0, mesesSet: new Set()
            });
        }
        const ba = mapAnio.get(anio);
        ba.preventivo += r.monto_preventivo;
        ba.correctivo += r.monto_correctivo;
        ba.rescate += r.monto_rescate;
        ba.total += r.total_sin_iva;
        ba.total_con_iva += r.total_con_iva;
        ba.registros++;
        ba.mesesSet.add(mesKey);
    });

    const resumenHistorico = Array.from(mapMes.values())
        .map(b => ({
            mes: b.mes,
            anio: b.anio,
            mes_label: b.mes_label,
            mes_key: b.mes_key,
            preventivo: Number(b.preventivo.toFixed(2)),
            correctivo: Number(b.correctivo.toFixed(2)),
            rescate: Number(b.rescate.toFixed(2)),
            total: Number(b.total.toFixed(2)),
            total_con_iva: Number(b.total_con_iva.toFixed(2)),
            meta_mensual: metaMensualRef.TOTAL,
            cumplimiento_pct: metaMensualRef.TOTAL > 0 ? Math.round((b.total / metaMensualRef.TOTAL) * 100) : 0,
            prev_count: b.prev_count,
            corr_count: b.corr_count,
            resc_count: b.resc_count,
            mixto_count: b.mixto_count,
            unidades_total: b.unidades_total
        }))
        .sort((a, b) => a.mes_key.localeCompare(b.mes_key));

    const resumenAnual = Array.from(mapAnio.values())
        .map(a => ({
            anio: a.anio,
            preventivo: Number(a.preventivo.toFixed(2)),
            correctivo: Number(a.correctivo.toFixed(2)),
            rescate: Number(a.rescate.toFixed(2)),
            total: Number(a.total.toFixed(2)),
            total_con_iva: Number(a.total_con_iva.toFixed(2)),
            registros: a.registros,
            meses_con_datos: a.mesesSet.size
        }))
        .sort((a, b) => a.anio.localeCompare(b.anio));

    // Filtrar para el detalle semanal / rango de fechas / gráficas activas
    let filtrados = baseSuc.slice();
    if (rangoFechas.filtrado_por_fecha) {
        filtrados = filtrados.filter(r => {
            const fIso = normalizarFechaISO_Gasto(r.fecha);
            if (!fIso) return false;
            if (rangoFechas.desde && fIso < rangoFechas.desde) return false;
            if (rangoFechas.hasta && fIso > rangoFechas.hasta) return false;
            return true;
        });
    } else if (filtroMes && filtroMes !== 'TODOS') {
        filtrados = filtrados.filter(r => r.mes === filtroMes);
    }
    if (filtroSemana && filtroSemana !== 'TODAS') {
        filtrados = filtrados.filter(r => String(r.semana_key) === filtroSemana || String(r.semana_label) === filtroSemana);
    }
    if (filtroCategoria && filtroCategoria !== 'TODAS') {
        filtrados = filtrados.filter(r => {
            if (filtroCategoria === 'MIXTO') return r.categoria === 'MIXTO';
            if (r.categoria === 'MIXTO' && (filtroCategoria === 'PREVENTIVO' || filtroCategoria === 'CORRECTIVO')) return true;
            return r.categoria === filtroCategoria;
        });
    }

    filtrados.sort((a, b) => {
        const fa = a.fecha || '9999-99-99', fb = b.fecha || '9999-99-99';
        if (fa !== fb) return fa.localeCompare(fb);
        return String(a.ref || a.id).localeCompare(String(b.ref || b.id));
    });

    // Agrupar por Semana Operativa (Lun-Sáb) y por Día
    const semanasMap = new Map();
    const diasMap = new Map();
    const provMap = new Map();
    const unidadesMap = new Map();

    let totalPrev = 0, totalCorr = 0, totalResc = 0;
    let cntPrev = 0, cntCorr = 0, cntResc = 0, cntMix = 0;

    filtrados.forEach(r => {
        totalPrev += r.monto_preventivo;
        totalCorr += r.monto_correctivo;
        totalResc += r.monto_rescate;
        if (r.categoria === 'MIXTO') { cntMix++; cntPrev++; cntCorr++; }
        else if (r.categoria === 'PREVENTIVO') cntPrev++;
        else if (r.categoria === 'RESCATE') cntResc++;
        else cntCorr++;

        const sk = `${r.mes}|${r.semana_key}`;
        if (!semanasMap.has(sk)) {
            semanasMap.set(sk, {
                mes: r.mes,
                anio: r.anio || '2026',
                semana_key: r.semana_key,
                semana_num: r.semana_num,
                semana_label: r.semana_label,
                preventivo: 0, correctivo: 0, rescate: 0, total: 0, total_con_iva: 0, registros: 0
            });
        }
        const sb = semanasMap.get(sk);
        sb.preventivo += r.monto_preventivo;
        sb.correctivo += r.monto_correctivo;
        sb.rescate += r.monto_rescate;
        sb.total += r.total_sin_iva;
        sb.total_con_iva += r.total_con_iva;
        sb.registros++;

        const fDia = normalizarFechaISO_Gasto(r.fecha);
        if (fDia) {
            if (!diasMap.has(fDia)) {
                diasMap.set(fDia, {
                    fecha: fDia,
                    dia_label: `${fDia.slice(8, 10)}/${fDia.slice(5, 7)}`,
                    preventivo: 0, correctivo: 0, rescate: 0, total: 0, total_con_iva: 0, registros: 0
                });
            }
            const db = diasMap.get(fDia);
            db.preventivo += r.monto_preventivo;
            db.correctivo += r.monto_correctivo;
            db.rescate += r.monto_rescate;
            db.total += r.total_sin_iva;
            db.total_con_iva += r.total_con_iva;
            db.registros++;
        }

        // Proveedores
        if (Array.isArray(r.proveedores) && r.proveedores.length > 0) {
            r.proveedores.forEach(p => {
                const nom = String(p.proveedor || 'Sin especificar').trim().toUpperCase();
                if (!provMap.has(nom)) provMap.set(nom, { proveedor: nom, total: 0, eventos: 0 });
                const pb = provMap.get(nom);
                pb.total += Number(p.subtotal) || 0;
                pb.eventos++;
            });
        } else if (r.total_sin_iva > 0) {
            const nom = 'TALLER / INVENTARIO';
            if (!provMap.has(nom)) provMap.set(nom, { proveedor: nom, total: 0, eventos: 0 });
            provMap.get(nom).total += r.total_sin_iva;
            provMap.get(nom).eventos++;
        }

        // Unidades más costosas
        const ec = String(r.economico || '').trim();
        if (ec) {
            if (!unidadesMap.has(ec)) unidadesMap.set(ec, { economico: ec, total: 0, total_con_iva: 0, eventos: 0, preventivo: 0, correctivo: 0, rescate: 0 });
            const ub = unidadesMap.get(ec);
            ub.total += r.total_sin_iva;
            ub.total_con_iva += r.total_con_iva;
            ub.eventos++;
            ub.preventivo += r.monto_preventivo;
            ub.correctivo += r.monto_correctivo;
            ub.rescate += r.monto_rescate;
        }
    });

    const porSemana = Array.from(semanasMap.values())
        .map(s => ({
            ...s,
            preventivo: Number(s.preventivo.toFixed(2)),
            correctivo: Number(s.correctivo.toFixed(2)),
            rescate: Number(s.rescate.toFixed(2)),
            total: Number(s.total.toFixed(2)),
            total_con_iva: Number(s.total_con_iva.toFixed(2))
        }))
        .sort((a, b) => String(a.semana_key).localeCompare(String(b.semana_key)));

    const porDia = Array.from(diasMap.values())
        .map(d => ({
            ...d,
            preventivo: Number(d.preventivo.toFixed(2)),
            correctivo: Number(d.correctivo.toFixed(2)),
            rescate: Number(d.rescate.toFixed(2)),
            total: Number(d.total.toFixed(2)),
            total_con_iva: Number(d.total_con_iva.toFixed(2))
        }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha));

    const porProveedor = Array.from(provMap.values())
        .map(p => ({ ...p, total: Number(p.total.toFixed(2)) }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 15);

    const topUnidades = Array.from(unidadesMap.values())
        .map(u => ({
            ...u,
            total: Number(u.total.toFixed(2)),
            total_con_iva: Number(u.total_con_iva.toFixed(2)),
            preventivo: Number(u.preventivo.toFixed(2)),
            correctivo: Number(u.correctivo.toFixed(2)),
            rescate: Number(u.rescate.toFixed(2))
        }))
        .sort((a, b) => b.total - a.total)
        .slice(0, 15);

    // Determinar meta del periodo exactamente según preset/rango (diaria, semanal, mensual o acumulada)
    let factorTipo = 'mensual';
    let factorMult = 1;
    let modoMetaLabel = 'Meta Mensual';

    if (filtroSemana && filtroSemana !== 'TODAS') {
        factorTipo = 'semanal';
        factorMult = 1;
        modoMetaLabel = 'Meta Semanal (Lun-Sáb)';
    } else if (rangoFechas.preset === 'hoy' || rangoFechas.preset === 'ayer' || rangoFechas.dias === 1) {
        factorTipo = 'semanal';
        factorMult = 1 / 6;
        modoMetaLabel = 'Meta Diaria (1/6 Semanal)';
    } else if (rangoFechas.preset === 'semana' || rangoFechas.preset === 'semana_anterior' || rangoFechas.preset === 'semana_pasada' || (rangoFechas.dias >= 2 && rangoFechas.dias <= 7)) {
        factorTipo = 'semanal';
        factorMult = (rangoFechas.dias >= 2 && rangoFechas.dias < 6) ? (rangoFechas.dias / 6) : 1;
        modoMetaLabel = rangoFechas.dias === 6 || rangoFechas.dias === 7 ? 'Meta Semanal' : `Meta Semanal (${rangoFechas.dias} días)`;
    } else if (rangoFechas.preset === 'mes' || rangoFechas.preset === 'mes_anterior' || rangoFechas.preset === 'mes_pasado' || (filtroMes && filtroMes !== 'TODOS' && !rangoFechas.filtrado_por_fecha)) {
        factorTipo = 'mensual';
        factorMult = 1;
        modoMetaLabel = 'Meta Mensual';
    } else if (!rangoFechas.filtrado_por_fecha && (!filtroMes || filtroMes === 'TODOS')) {
        const numMesesHist = resumenHistorico.filter(m => m.total > 0).length || 1;
        factorTipo = 'mensual';
        factorMult = numMesesHist;
        modoMetaLabel = `Meta Acumulada (${numMesesHist} meses)`;
    } else if (rangoFechas.dias > 7 && rangoFechas.dias <= 31) {
        // Detectar si el rango es prácticamente un mes completo (ej. día 1 al último del mes)
        const esMesCompleto = rangoFechas.desde && rangoFechas.hasta && rangoFechas.desde.slice(0, 7) === rangoFechas.hasta.slice(0, 7) && rangoFechas.desde.endsWith('-01') && rangoFechas.dias >= 28;
        if (esMesCompleto) {
            factorTipo = 'mensual';
            factorMult = 1;
            modoMetaLabel = 'Meta Mensual';
        } else {
            factorTipo = 'semanal';
            factorMult = rangoFechas.dias / 7;
            modoMetaLabel = `Meta Proporcional (${rangoFechas.dias} días)`;
        }
    } else {
        factorTipo = 'mensual';
        const mesesApprox = Math.max(1, Number((rangoFechas.dias / 30.4375).toFixed(2)));
        factorMult = mesesApprox;
        modoMetaLabel = `Meta Proporcional (${rangoFechas.dias} días)`;
    }

    const baseMeta = factorTipo === 'semanal' ? metaSemanalRef : metaMensualRef;
    const baseTotalMeta = Number(baseMeta.TOTAL ?? (baseMeta.PREVENTIVO + baseMeta.CORRECTIVO + baseMeta.RESCATE)) || 0;
    const esModoGlobal = (metas.modo === 'global');
    const targetsPeriodo = {
        PREVENTIVO: esModoGlobal ? 0 : Number((baseMeta.PREVENTIVO * factorMult).toFixed(2)),
        CORRECTIVO: esModoGlobal ? 0 : Number((baseMeta.CORRECTIVO * factorMult).toFixed(2)),
        RESCATE: esModoGlobal ? 0 : Number((baseMeta.RESCATE * factorMult).toFixed(2)),
        TOTAL: Number((baseTotalMeta * factorMult).toFixed(2)),
        modo_label: modoMetaLabel,
        tipo_base: factorTipo,
        modo_distribucion: esModoGlobal ? 'global' : 'categoria'
    };

    // Opciones de semana disponibles para el mes/rango seleccionado
    const baseMesParaSemanas = rangoFechas.filtrado_por_fecha
        ? baseSuc.filter(r => {
            const fIso = normalizarFechaISO_Gasto(r.fecha);
            if (!fIso) return false;
            if (rangoFechas.desde && fIso < rangoFechas.desde) return false;
            if (rangoFechas.hasta && fIso > rangoFechas.hasta) return false;
            return true;
        })
        : ((filtroMes && filtroMes !== 'TODOS') ? baseSuc.filter(r => r.mes === filtroMes) : baseSuc);

    const semanasDisponiblesMap = new Map();
    baseMesParaSemanas.forEach(r => {
        if (r.semana_key && !semanasDisponiblesMap.has(r.semana_key)) {
            semanasDisponiblesMap.set(r.semana_key, { key: r.semana_key, label: r.semana_label, mes: r.mes, anio: r.anio });
        }
    });
    const semanasDisponibles = Array.from(semanasDisponiblesMap.values())
        .sort((a, b) => String(a.key).localeCompare(String(b.key)));

    const totalNetoSinIva = Number((totalCorr + totalPrev + totalResc).toFixed(2));
    return {
        success: true,
        filtros: {
            mes: filtroMes,
            semana: filtroSemana,
            categoria: filtroCategoria,
            sucursal: filtroSucursal,
            ...rangoFechas
        },
        metas_configuradas: metas,
        targets_mensuales: metaMensualRef,
        targets_semanales: metaSemanalRef,
        targets_periodo: targetsPeriodo,
        resumen_mes: {
            correctivos: { cantidad: cntCorr, costo: Number(totalCorr.toFixed(2)), costo_con_iva: Number((totalCorr * 1.16).toFixed(2)) },
            preventivos: { cantidad: cntPrev, costo: Number(totalPrev.toFixed(2)), costo_con_iva: Number((totalPrev * 1.16).toFixed(2)) },
            rescates: { cantidad: cntResc, costo: Number(totalResc.toFixed(2)), costo_con_iva: Number((totalResc * 1.16).toFixed(2)) },
            mixtos: { cantidad: cntMix },
            total: { cantidad: filtrados.length, costo: totalNetoSinIva, costo_con_iva: Number((totalNetoSinIva * 1.16).toFixed(2)) }
        },
        resumen_historico: resumenHistorico,
        resumen_anual: resumenAnual,
        meses_disponibles: Array.from(new Set(resumenHistorico.map(m => m.mes))),
        anios_disponibles: resumenAnual.map(a => a.anio),
        semanas_disponibles: semanasDisponibles,
        por_semana: porSemana,
        por_dia: porDia,
        por_proveedor: porProveedor,
        top_unidades: topUnidades,
        correctivos: filtrados.filter(r => r.categoria === 'CORRECTIVO' || r.categoria === 'MIXTO'),
        preventivos: filtrados.filter(r => r.categoria === 'PREVENTIVO' || r.categoria === 'MIXTO'),
        mixtos: filtrados.filter(r => r.categoria === 'MIXTO'),
        rescates: filtrados.filter(r => r.categoria === 'RESCATE'),
        registros: filtrados
    };
}

app.get('/api/reportes/semanal/metas', async (req, res) => {
    try {
        const metas = await obtenerMetasGastos();
        res.json({ success: true, metas });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/reportes/semanal/metas', async (req, res) => {
    try {
        const body = req.body || {};
        const metas = await guardarMetasGastos({
            modo: body.modo === 'global' ? 'global' : 'categoria',
            mensual: body.mensual,
            semanal: body.semanal,
            updated_by: body.updated_by || 'Gerencia'
        });
        res.json({ success: true, metas });
    } catch (err) {
        console.error('[Metas Save Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/reportes/semanal', async (req, res) => {
    try {
        const rep = await construirReporteSemanalConsolidado(req.query || {});
        res.json(rep);
    } catch (err) {
        console.error('[Reporte Semanal Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/reportes/semanal/excel', async (req, res) => {
    try {
        if (!xlsx) return res.status(500).json({ success: false, error: 'Librería xlsx no disponible en servidor' });
        const rep = await construirReporteSemanalConsolidado(req.query || {});
        const wb = xlsx.utils.book_new();

        const buildTotalSemanaMap = (rows) => {
            const sums = {};
            const lastIdx = {};
            rows.forEach((r, idx) => {
                const sk = String(r.semana_key || r.semana_label || '');
                sums[sk] = (sums[sk] || 0) + (Number(r.total) || 0);
                lastIdx[sk] = idx;
            });
            return { sums, lastIdx };
        };

        // 1. HOJA CORRECTIVOS
        const corrMeta = buildTotalSemanaMap(rep.correctivos);
        const corrRows = rep.correctivos.map((r, idx) => {
            const p = r.proveedores || [];
            const sk = String(r.semana_key || r.semana_label || '');
            const totalSem = corrMeta.lastIdx[sk] === idx ? Number((corrMeta.sums[sk] || 0).toFixed(2)) : '';
            return {
                'REF.': r.ref || '',
                'MES': r.mes || '',
                'SEMANA / FOLIO': r.folio || r.semana_label || r.semana_num || '',
                'FECHA': r.fecha || '',
                'ECONOMICO': r.economico || '',
                'OPERADOR': r.operador || '',
                'TIPO DE SERVICIO': r.tipo_servicio || '',
                'STATUS': r.status || 'listo',
                'F. COMPROMISO': r.fecha_compromiso || '',
                'RESPONSABLE': r.responsable || '',
                'UBICACIÓN': r.ubicacion || '',
                'PROVEEDOR 1': p[0] ? p[0].proveedor : '',
                'FACTURA 1': p[0] ? p[0].factura : '',
                'SUBTOTAL 1': p[0] ? p[0].subtotal : '',
                'PROVEEDOR 2': p[1] ? p[1].proveedor : '',
                'FACTURA 2': p[1] ? p[1].factura : '',
                'SUBTOTAL 2': p[1] ? p[1].subtotal : '',
                'PROVEEDOR 3': p[2] ? p[2].proveedor : '',
                'FACTURA 3': p[2] ? p[2].factura : '',
                'SUBTOTAL 3': p[2] ? p[2].subtotal : '',
                'PROVEEDOR 4': p[3] ? p[3].proveedor : '',
                'FACTURA 4': p[3] ? p[3].factura : '',
                'SUBTOTAL 4': p[3] ? p[3].subtotal : '',
                'TOTAL': Number(r.total) || 0,
                'DIAGNOSTICO': r.diagnostico || '',
                'COMENTARIOS': r.comentarios || '',
                'TOTAL X SEMANA': totalSem
            };
        });
        const wsCorr = xlsx.utils.json_to_sheet(corrRows.length ? corrRows : [{ 'REF.': 'Sin registros en el periodo' }]);
        xlsx.utils.book_append_sheet(wb, wsCorr, 'CORRECTIVOS');

        // 2. HOJA PREVENTIVOS
        const prevMeta = buildTotalSemanaMap(rep.preventivos);
        const prevRows = rep.preventivos.map((r, idx) => {
            const p0 = (r.proveedores && r.proveedores[0]) || {};
            const sk = String(r.semana_key || r.semana_label || '');
            const totalSem = prevMeta.lastIdx[sk] === idx ? Number((prevMeta.sums[sk] || 0).toFixed(2)) : '';
            return {
                'REF.': r.ref || '',
                'MES': r.mes || '',
                'SEMANA / FOLIO': r.folio || r.semana_label || r.semana_num || '',
                'FECHA': r.fecha || '',
                'ECONOMICO': r.economico || '',
                'OPERADOR': r.operador || '',
                'TIPO': r.tipo_servicio || 'preventivo',
                'STATUS': r.status || 'listo',
                'RESPONSABLE': r.responsable || '',
                'UBICACIÓN': r.ubicacion || '',
                'PROVEEDOR 1': p0.proveedor || '',
                'FACTURA 1': p0.factura || '',
                'PIEZAS': r.piezas || '',
                'CANTIDAD': Number(r.cantidad) || 1,
                'TOTAL': Number(r.total) || 0,
                'DIAGNOSTICO': r.diagnostico || '',
                'COMENTARIOS': r.comentarios || '',
                'TOTAL X SEMANA': totalSem
            };
        });
        const wsPrev = xlsx.utils.json_to_sheet(prevRows.length ? prevRows : [{ 'REF.': 'Sin registros en el periodo' }]);
        xlsx.utils.book_append_sheet(wb, wsPrev, 'PREVENTIVOS');

        // 3. HOJA RESC.CARRETERO
        const rescMeta = buildTotalSemanaMap(rep.rescates);
        const rescRows = rep.rescates.map((r, idx) => {
            const p = r.proveedores || [];
            const sk = String(r.semana_key || r.semana_label || '');
            const totalSem = rescMeta.lastIdx[sk] === idx ? Number((rescMeta.sums[sk] || 0).toFixed(2)) : '';
            return {
                'REF.': r.ref || '',
                'MES': r.mes || '',
                'SEMANA / FOLIO': r.folio || r.semana_label || r.semana_num || '',
                'FECHA': r.fecha || '',
                'ECONOMICO': r.economico || '',
                'OPERADOR': r.operador || '',
                'TIPO DE RESCATE': r.tipo_servicio || '',
                'STATUS': r.status || 'listo',
                'F. COMPROMISO': r.fecha_compromiso || '',
                'RESPONSABLE': r.responsable || '',
                'UBICACIÓN': r.ubicacion || '',
                'PROVEEDOR 1': p[0] ? p[0].proveedor : '',
                'FACTURA 1': p[0] ? p[0].factura : '',
                'SUBTOTAL 1': p[0] ? p[0].subtotal : '',
                'PROVEEDOR 2': p[1] ? p[1].proveedor : '',
                'FACTURA 2': p[1] ? p[1].factura : '',
                'SUBTOTAL 2': p[1] ? p[1].subtotal : '',
                'PROVEEDOR 3': p[2] ? p[2].proveedor : '',
                'FACTURA 3': p[2] ? p[2].factura : '',
                'SUBTOTAL 3': p[2] ? p[2].subtotal : '',
                'TOTAL': Number(r.total) || 0,
                'DIAGNOSTICO': r.diagnostico || '',
                'COMENTARIOS': r.comentarios || '',
                'TOTAL X SEMANA': totalSem
            };
        });
        const wsResc = xlsx.utils.json_to_sheet(rescRows.length ? rescRows : [{ 'REF.': 'Sin registros en el periodo' }]);
        xlsx.utils.book_append_sheet(wb, wsResc, 'RESC.CARRETERO');

        // 4. HOJA RESUMEN MENSUAL
        const rm = rep.resumen_mes;
        const wsResMes = xlsx.utils.json_to_sheet([
            { 'MANTENIMIENTOS': 'CORRECTIVOS', 'CANTIDAD': rm.correctivos.cantidad, 'COSTO': rm.correctivos.costo, 'TARGET MENSUAL': rep.targets_mensuales.CORRECTIVO },
            { 'MANTENIMIENTOS': 'PREVENTIVOS', 'CANTIDAD': rm.preventivos.cantidad, 'COSTO': rm.preventivos.costo, 'TARGET MENSUAL': rep.targets_mensuales.PREVENTIVO },
            { 'MANTENIMIENTOS': 'RESC. CARRETERO', 'CANTIDAD': rm.rescates.cantidad, 'COSTO': rm.rescates.costo, 'TARGET MENSUAL': rep.targets_mensuales.RESCATE },
            { 'MANTENIMIENTOS': 'TOTAL GENERAL', 'CANTIDAD': rm.total.cantidad, 'COSTO': rm.total.costo, 'TARGET MENSUAL': rep.targets_mensuales.TOTAL }
        ]);
        xlsx.utils.book_append_sheet(wb, wsResMes, 'RESUMEN MENSUAL');

        // 5. HOJA GASTOS (HISTÓRICO)
        const gastosRows = rep.resumen_historico.map(m => ({
            'MES': m.mes,
            'PREVENTIVO': m.preventivo,
            'TARGET PREVENTIVO': rep.targets_mensuales.PREVENTIVO,
            'CORRECTIVO': m.correctivo,
            'TARGET CORRECTIVO': rep.targets_mensuales.CORRECTIVO,
            'RESCATES CARRETEROS': m.rescate,
            'TARGET RESCATES': rep.targets_mensuales.RESCATE,
            'TOTAL': m.total,
            'UNIDADES': m.unidades_total
        }));
        const wsGastos = xlsx.utils.json_to_sheet(gastosRows);
        xlsx.utils.book_append_sheet(wb, wsGastos, 'GASTOS');

        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
        const sufijo = (rep.filtros && rep.filtros.mes && rep.filtros.mes !== 'TODOS') ? rep.filtros.mes : '2026_CONSOLIDADO';
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="Bitacora_Gastos_Taller_${sufijo}.xlsx"`);
        res.send(buf);
    } catch (err) {
        console.error('[Export Excel Semanal Error]:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/reportes/semanal/registro', async (req, res) => {
    try {
        const b = req.body || {};
        const fechaISO = normalizarFechaISO_Gasto(b.fecha) || getMxDateISO();
        const semOp = getSemanaOperativaLunSab(fechaISO);
        const mes = String(b.mes || NUM_TO_MES_NOMBRE[fechaISO.slice(5, 7)] || 'DICIEMBRE').toUpperCase();
        const provs = normalizarListaProveedores(b.proveedores, b.proveedor, b.factura, b.total);
        const totalCalc = provs.reduce((s, p) => s + (Number(p.subtotal) || 0), 0);
        const total = Number(b.total) > 0 ? Number(Number(b.total).toFixed(2)) : Number(totalCalc.toFixed(2));
        const item = {
            id: b.id || `MANUAL-${Date.now()}`,
            categoria: String(b.categoria || 'CORRECTIVO').toUpperCase(),
            ref: String(b.ref || '').trim() || `M-${String(Date.now()).slice(-4)}`,
            mes,
            semana_num: Number(b.semana_num) || semOp.num,
            semana_rango: b.semana_rango || semOp.rango,
            folio: String(b.folio || '').trim(),
            fecha: fechaISO,
            economico: String(b.economico || '').trim(),
            operador: String(b.operador || '').trim(),
            tipo_servicio: String(b.tipo_servicio || '').trim() || (String(b.categoria).toUpperCase() === 'PREVENTIVO' ? 'preventivo' : (String(b.categoria).toUpperCase() === 'RESCATE' ? 'rescate proveedor' : 'correctivo larmont')),
            status: String(b.status || 'listo').trim(),
            fecha_compromiso: normalizarFechaISO_Gasto(b.fecha_compromiso) || fechaISO,
            responsable: String(b.responsable || 'Taller').trim(),
            ubicacion: String(b.ubicacion || 'Apodaca').trim(),
            proveedores: provs,
            piezas: String(b.piezas || '').trim(),
            cantidad: Number(b.cantidad) || 1,
            total,
            diagnostico: String(b.diagnostico || '').trim(),
            comentarios: String(b.comentarios || '').trim(),
            origen: b.origen || 'manual',
            origen_ref_id: b.origen_ref_id || null
        };
        if (dbERP && typeof dbERP.guardarGastoSemanal === 'function') {
            await dbERP.guardarGastoSemanal(item);
        }
        broadcastSSE('gastos_semanales_updated', { id: item.id, accion: 'crear' });
        res.json({ success: true, registro: item });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.put('/api/reportes/semanal/registro/:id', async (req, res) => {
    try {
        const regId = String(req.params.id || '').trim();
        const b = req.body || {};
        const fechaISO = normalizarFechaISO_Gasto(b.fecha) || getMxDateISO();
        const semOp = getSemanaOperativaLunSab(fechaISO);
        const mes = String(b.mes || NUM_TO_MES_NOMBRE[fechaISO.slice(5, 7)] || 'DICIEMBRE').toUpperCase();
        const provs = normalizarListaProveedores(b.proveedores, b.proveedor, b.factura, b.total);
        const totalCalc = provs.reduce((s, p) => s + (Number(p.subtotal) || 0), 0);
        const total = Number(b.total) > 0 ? Number(Number(b.total).toFixed(2)) : Number(totalCalc.toFixed(2));
        const isLive = regId.startsWith('LIVE-');
        const targetId = isLive ? `OVR-${regId}` : regId;
        const item = {
            id: targetId,
            categoria: String(b.categoria || 'CORRECTIVO').toUpperCase(),
            ref: String(b.ref || '').trim(),
            mes,
            semana_num: Number(b.semana_num) || semOp.num,
            semana_rango: b.semana_rango || semOp.rango,
            folio: String(b.folio || '').trim(),
            fecha: fechaISO,
            economico: String(b.economico || '').trim(),
            operador: String(b.operador || '').trim(),
            tipo_servicio: String(b.tipo_servicio || '').trim(),
            status: String(b.status || 'listo').trim(),
            fecha_compromiso: normalizarFechaISO_Gasto(b.fecha_compromiso) || fechaISO,
            responsable: String(b.responsable || 'Taller').trim(),
            ubicacion: String(b.ubicacion || 'Apodaca').trim(),
            proveedores: provs,
            piezas: String(b.piezas || '').trim(),
            cantidad: Number(b.cantidad) || 1,
            total,
            diagnostico: String(b.diagnostico || '').trim(),
            comentarios: String(b.comentarios || '').trim(),
            origen: b.origen || 'manual_edit',
            origen_ref_id: isLive ? regId : (b.origen_ref_id || null)
        };
        if (dbERP && typeof dbERP.guardarGastoSemanal === 'function') {
            await dbERP.guardarGastoSemanal(item);
        }
        broadcastSSE('gastos_semanales_updated', { id: item.id, accion: 'editar' });
        res.json({ success: true, registro: item });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/reportes/semanal/registro/:id', async (req, res) => {
    try {
        const regId = String(req.params.id || '').trim();
        if (dbERP && typeof dbERP.eliminarGastoSemanal === 'function') {
            await dbERP.eliminarGastoSemanal(regId);
        }
        broadcastSSE('gastos_semanales_updated', { id: regId, accion: 'eliminar' });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/preventivos/bitacora', async (req, res) => {
    const manualSync = req.query.sync === 'true';
    if (manualSync || !cachePreventivosFirestore) {
        try {
            await sincronizarPreventivosConFirestore(manualSync);
        } catch(e) {}
    }
    let bitacora = getBitacoraPreventivos();
    const unidadParam = req.query.unidad ? String(req.query.unidad).trim() : null;
    if (unidadParam) {
        bitacora = bitacora.filter(b => String(b.unidad).trim() === unidadParam);
    }
    res.json({
        success: true,
        source: 'Bitácora Oficial de Mantenimientos CESS',
        data: bitacora,
        bitacora: bitacora,
        count: bitacora.length
    });
});

// --- GESTOR DE TÍTULOS DE COLUMNAS DEL TABLERO ---
app.get('/api/columnas/titulos', (req, res) => {
    res.json({ success: true, titulos: getTitulosColumnas() });
});

app.post('/api/columnas/titulos', (req, res) => {
    const titulos = req.body;
    if (!titulos || typeof titulos !== 'object') {
        return res.status(400).json({ success: false, error: 'Datos de títulos inválidos' });
    }
    const current = getTitulosColumnas();
    const updated = { ...current, ...titulos };
    saveTitulosColumnas(updated);
    broadcastSSE('columnas_updated', { titulos: updated });
    res.json({ success: true, titulos: updated });
});

// --- CONSULTA DETALLADA DE FOLIO DE ALMACÉN ---
app.get('/api/almacen/folio/:folio/detalle', (req, res) => {
    const folio = String(req.params.folio || '').trim();
    const unidadParam = req.query.unidad ? String(req.query.unidad).trim() : '';
    const data = getAlmacenData();
    const movimientos = data.movimientos || data.salidas || [];
    const catalog = data.catalog || {};

    // Buscar si hay unidad vinculada a este folio
    const unidades = getUnidades();
    const archivadas = getUnidadesArchivadas();
    const remolques = getRemolques();
    const uMatch = (unidadParam ? (unidades.find(u => String(u.id).trim() === unidadParam) || archivadas.find(u => String(u.id).trim() === unidadParam) || remolques.find(r => String(r.id).trim().toUpperCase() === unidadParam.toUpperCase())) : null)
        || unidades.find(u => String(u.folio_almacen).trim() === folio)
        || archivadas.find(u => String(u.folio_almacen).trim() === folio)
        || remolques.find(r => String(r.folio_almacen).trim() === folio);

    const targetUnitId = uMatch ? String(uMatch.id).trim().toUpperCase() : (unidadParam ? unidadParam.toUpperCase() : '');
    const targetUnitClean = targetUnitId.replace(/^0+/, '');

    // REGLA ESTRICTA ERP: El detalle de un folio de almacén debe devolver ÚNICAMENTE
    // las refacciones y movimientos registrados bajo ese número de folio exacto.
    const matches = movimientos.filter(m => {
        if (m.anulado) return false;
        if (m.tipo && m.tipo !== 'S' && m.tipo !== 'E/S') return false;
        const mFolio = String(m.folio || '').trim();
        return folio && mFolio === folio;
    });

    if (matches.length === 0) {
        if (uMatch && Array.isArray(uMatch.piezas) && uMatch.piezas.length > 0) {
            // Filtrar ÚNICAMENTE piezas que coincidan EXACTAMENTE con este folio específico
            const piezasFolio = uMatch.piezas.filter(pz => {
                const pzF = String(pz.folio_almacen || pz.folio || '').trim();
                return pzF && pzF === folio;
            });
            if (piezasFolio.length > 0) {
                let totalPiezasCount = 0;
                const items = piezasFolio.map((pz, idx) => {
                    const pu = Number(pz.precio_unitario) || 0;
                    const cant = Number(pz.cantidad) || 1;
                    totalPiezasCount += cant;
                    const tot = Math.round((Number(pz.costo_total !== undefined ? pz.costo_total : (pu * cant))) * 100) / 100;
                    const subtotal = tot;
                    const totConIva = Math.round(subtotal * 1.16 * 100) / 100;
                    const puConIva = Math.round(pu * 1.16 * 100) / 100;
                    return {
                        id_item: pz.id || 'pz_' + idx,
                        id_pieza: pz.id_pieza || '',
                        numero_parte: pz.numero_parte || '--',
                        descripcion: pz.descripcion || 'Refacción vinculada',
                        marca: pz.marca || '',
                        cantidad: cant,
                        precio_unitario: pu,
                        precio_con_iva: puConIva,
                        subtotal: subtotal,
                        total_costo: tot,
                        costo_total: tot,
                        total_con_iva: totConIva,
                        fecha: pz.fecha_recepcion || '--',
                        solicitante: pz.solicitante || 'Personal Taller',
                        unidad: uMatch.id,
                        tipo_trabajo: pz.tipo_trabajo || clasificarPiezaPreventivoOCorrectivo(pz.descripcion, pz.numero_parte)
                    };
                });
                const costoTotal = Math.round(items.reduce((acc, it) => acc + (Number(it.costo_total) || 0), 0) * 100) / 100;
                const totalConIva = Math.round(items.reduce((acc, it) => acc + (Number(it.total_con_iva) || 0), 0) * 100) / 100;
                return res.json({
                    success: true,
                    folio,
                    unidad: uMatch.id,
                    solicitante: 'Personal Taller',
                    fecha: items[0]?.fecha || '--',
                    items,
                    total_piezas: totalPiezasCount,
                    total_renglones: items.length,
                    costo_total: costoTotal,
                    costoTotal: costoTotal,
                    costo_iva: Math.round((totalConIva - costoTotal) * 100) / 100,
                    costo_total_con_iva: totalConIva
                });
            }
        }
        // Si no hay refacciones surtidas aún para este folio en almacén, devolver lista vacía y $0.00
        return res.json({
            success: true,
            folio,
            unidad: targetUnitId,
            solicitante: uMatch ? (uMatch.solicitante || 'Personal Taller') : 'Almacén Central',
            fecha: '--',
            items: [],
            total_piezas: 0,
            total_renglones: 0,
            costo_total: 0,
            costoTotal: 0,
            costo_iva: 0,
            costo_total_con_iva: 0,
            mensaje: 'Folio activo en taller, pendiente de surtido de refacciones en almacén'
        });
    }

    let totalPiezasCount = 0;
    const items = matches.map(m => {
        const itemCat = catalog[m.id_pieza] || Object.values(catalog).find(c => c.numero_parte && c.numero_parte === m.numero_parte) || {};
        let pu = getPiezaPrecioUnitario(m, catalog);
        const cant = Number(m.cantidad) || 1;
        totalPiezasCount += cant;

        // Si el precio de almacén viene en 0, verificar si la unidad ya tiene esta pieza con precio válido
        if (pu <= 0 && uMatch && Array.isArray(uMatch.piezas)) {
            const pMatch = uMatch.piezas.find(p => String(p.id) === String(m.id) || (p.numero_parte && p.numero_parte === m.numero_parte) || (p.descripcion && p.descripcion.toLowerCase() === (m.descripcion || '').toLowerCase()));
            if (pMatch && Number(pMatch.precio_unitario) > 0) {
                pu = Number(pMatch.precio_unitario);
            }
        }

        const total = Math.round(cant * pu * 100) / 100;
        const subtotal = total;
        const totConIva = Math.round(subtotal * 1.16 * 100) / 100;
        const puConIva = Math.round(pu * 1.16 * 100) / 100;
        return {
            id_item: m.id || m.numero_parte,
            id_pieza: m.id_pieza,
            numero_parte: m.numero_parte || itemCat.numero_parte || '--',
            descripcion: m.descripcion || itemCat.descripcion || m.concepto || 'Refacción',
            marca: m.marca || itemCat.marca || '',
            cantidad: cant,
            precio_unitario: pu,
            precio_con_iva: puConIva,
            subtotal: subtotal,
            total_costo: total,
            costo_total: total,
            total_con_iva: totConIva,
            fecha: m.fecha || m.fecha_salida || '--',
            solicitante: m.solicitante || m.entregado_a || '--',
            unidad: m.unidad_camion || m.unidad || '--',
            tipo_trabajo: m.tipo_trabajo || clasificarPiezaPreventivoOCorrectivo(m.descripcion || itemCat.descripcion, m.numero_parte || itemCat.numero_parte)
        };
    });

    let costoTotal = items.reduce((acc, it) => acc + (Number(it.costo_total !== undefined ? it.costo_total : it.total_costo) || 0), 0);
    costoTotal = Math.round(costoTotal * 100) / 100;
    const totalConIva = Math.round(items.reduce((acc, it) => acc + (Number(it.total_con_iva) || 0), 0) * 100) / 100;

    res.json({
        success: true,
        folio,
        unidad: matches[0].unidad_camion || matches[0].unidad || (uMatch ? uMatch.id : '--'),
        solicitante: matches[0].solicitante || matches[0].entregado_a || '--',
        fecha: matches[0].fecha || matches[0].fecha_salida || '--',
        items,
        total_piezas: totalPiezasCount,
        total_renglones: items.length,
        costo_total: costoTotal,
        costoTotal: costoTotal,
        costo_iva: Math.round((totalConIva - costoTotal) * 100) / 100,
        costo_total_con_iva: totalConIva
    });
});

// --- 24. MÓDULO DE RESCATES CARRETEROS (AUXILIO EN RUTA) ---
app.get('/api/rescates', async (req, res) => {
    let list = [];
    if (dbERP && typeof dbERP.obtenerRescatesTaller === 'function') {
        try {
            list = await dbERP.obtenerRescatesTaller();
        } catch (e) {
            list = [];
        }
    }
    if (!list || list.length === 0) {
        list = getRescates();
    }
    // FILTRADO ESTRICTO ERP: Eliminar definitivamente el rescate de prueba de la unidad 75
    list = list.filter(r => String(r.unidad).trim() !== '75');

    const listNormalizada = list.map(r => ({
        ...r,
        estado: r.estado || r.estatus || 'EN_CAMINO',
        estatus: r.estado || r.estatus || 'EN_CAMINO',
        km: r.km || r.kilometro || '',
        kilometro: r.kilometro || r.km || '',
        telefono_operador: r.telefono_operador || r.tel || ''
    }));
    const activos = listNormalizada.filter(r => r.estado !== 'CONCLUIDO');
    const concluidos = listNormalizada.filter(r => r.estado === 'CONCLUIDO');
    const costoTotal = listNormalizada.reduce((acc, r) => acc + (Number(r.costo_real || r.costo_estimado) || 0), 0);

    res.json({
        success: true,
        stats: {
            total: listNormalizada.length,
            activos: activos.length,
            concluidos: concluidos.length,
            costoTotal
        },
        resumen: {
            total: listNormalizada.length,
            activos: activos.length,
            concluidos: concluidos.length,
            inversion_total: costoTotal
        },
        rescates: listNormalizada,
        data: listNormalizada
    });
});

app.post('/api/rescates', (req, res) => {
    const data = req.body;
    if (!data.unidad) {
        return res.status(400).json({ error: 'El número de unidad es obligatorio' });
    }

    const list = getRescates();
    const now = new Date();
    const id = data.id || `rc_${Date.now()}`;
    const folio = data.folio && String(data.folio).trim() ? String(data.folio).trim() : `RC-${Math.floor(1000 + Math.random() * 9000)}`;
    const kmVal = data.km || data.kilometro || 'S/K';
    const carreteraVal = data.carretera && String(data.carretera).trim() ? String(data.carretera).trim() : 'Carretera Federal / En ruta';
    const estadoVal = data.estado || data.estatus || 'EN_CAMINO';

    const nuevoRescate = {
        id,
        folio,
        unidad: String(data.unidad).trim(),
        operador: data.operador || 'Operador CESS',
        telefono_operador: data.telefono_operador || data.tel || '',
        fecha: data.fecha || getMxDateSlash(now),
        hora_reporte: data.hora_reporte || getMxTimeStr(now, false),
        carretera: carreteraVal,
        kilometro: kmVal,
        km: kmVal,
        tramo: data.tramo || '',
        sentido: data.sentido || 'Norte a Sur',
        falla_reportada: data.falla_reportada || 'Falla mecánica en carretera',
        tipo_falla: data.tipo_falla || 'Mecánica',
        estado: estadoVal,
        estatus: estadoVal,
        mecanico_asignado: data.mecanico_asignado || 'Auxilio Móvil CESS',
        proveedor_externo: data.proveedor_externo || '',
        costo_estimado: Number(data.costo_estimado) || 0,
        costo_real: Number(data.costo_real) || 0,
        tiempo_llegada: data.tiempo_llegada || 'En trayecto',
        tiempo_resolucion: data.tiempo_resolucion || 'En proceso',
        hora_conclusion: data.hora_conclusion || null,
        notas: data.notas || '',
        sucursal: data.sucursal || 'Apodaca'
    };

    const idx = list.findIndex(r => r.id === id);
    if (idx >= 0) {
        list[idx] = { ...list[idx], ...nuevoRescate };
    } else {
        list.unshift(nuevoRescate);
    }
    saveRescates(list);

    // Sincronizar OBLIGATORIAMENTE con el Tablero Kanban de Taller
    let unidades = getUnidades();
    let uTaller = unidades.find(u => String(u.id).trim().toUpperCase() === String(nuevoRescate.unidad).trim().toUpperCase());
    const descRescate = ` RESCATE CARRETERO (SOS EN RUTA): ${nuevoRescate.falla_reportada}. Carretera: ${nuevoRescate.carretera} (${kmVal}). Operador: ${nuevoRescate.operador}`;

    if (uTaller) {
        uTaller.es_rescate = nuevoRescate.estado !== 'CONCLUIDO';
        uTaller.tipo_procedimiento = 'rescate';
        uTaller.rescate_folio = nuevoRescate.folio;
        uTaller.rescate_tramo = `${nuevoRescate.carretera} ${kmVal}`.trim();
        uTaller.defecto = descRescate;
        uTaller.reporte = descRescate;
        if (!Array.isArray(uTaller.historial)) uTaller.historial = [];
        uTaller.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento: `Alerta Auxilio Vial: ${nuevoRescate.falla_reportada} en ${nuevoRescate.carretera} [Folio #${nuevoRescate.folio}]`,
            tipo: 'rescate_carretero'
        });
        saveUnidades(unidades);
    } else if (data.ingresar_a_taller === true) {
        // Solo si el usuario explícitamente solicita ingresar la unidad al patio del taller
        const nuevaUnidadRescate = {
            id: String(nuevoRescate.unidad).trim(),
            sucursal: nuevoRescate.sucursal || 'Apodaca',
            estado: (nuevoRescate.estado === 'CONCLUIDO') ? 'listo' : 'proceso',
            tipo_procedimiento: 'rescate',
            es_rescate: nuevoRescate.estado !== 'CONCLUIDO',
            rescate_folio: nuevoRescate.folio,
            rescate_tramo: `${nuevoRescate.carretera} ${kmVal}`.trim(),
            defecto: descRescate,
            reporte: descRescate,
            notas: nuevoRescate.notas || '',
            costo: Number(nuevoRescate.costo_estimado) || 0,
            fechaRefaccion: nuevoRescate.fecha || getMxDateISO(),
            categoriaFalla: nuevoRescate.tipo_falla || 'Mecánica',
            folio_almacen: '',
            piezas: [],
            avances: [{
                fecha: getMxDateSlash(),
                hora: getMxTimeStr(new Date(), false),
                texto: ` Auxilio en carretera registrado: ${nuevoRescate.carretera} (${kmVal}). Falla: ${nuevoRescate.falla_reportada}`,
                mecanico: nuevoRescate.mecanico_asignado || 'Auxilio Móvil',
                porcentaje: 20
            }],
            historial: [{
                fecha: new Date().toLocaleString('es-MX'),
                evento: ` Rescate Carretero registrado: ${nuevoRescate.falla_reportada} en ${nuevoRescate.carretera} (Folio #${nuevoRescate.folio})`,
                tipo: 'alta'
            }]
        };
        unidades.unshift(nuevaUnidadRescate);
        saveUnidades(unidades);
    }

    res.json({ success: true, rescate: nuevoRescate });
});

async function getRescatesSync() {
    let list = [];
    if (dbERP && typeof dbERP.obtenerRescatesTaller === 'function') {
        try {
            list = await dbERP.obtenerRescatesTaller();
        } catch (e) {
            list = [];
        }
    }
    if (!list || list.length === 0) {
        list = getRescates();
    }
    return (list || []).filter(r => String(r.unidad).trim() !== '75');
}

async function saveRescatesAwait(rescates) {
    try {
        const limpios = (rescates || []).filter(r => String(r.unidad).trim() !== '75');
        fs.writeFileSync(RESCATES_FILE, JSON.stringify(limpios, null, 2), 'utf8');
        if (dbERP && typeof dbERP.guardarRescatesTaller === 'function') {
            await dbERP.guardarRescatesTaller(limpios);
        }
        if (typeof broadcastSSE === 'function') {
            broadcastSSE('rescates_updated', { rescates: limpios, count: limpios.length });
        }
        return true;
    } catch (e) {
        console.error('Error guardando taller_rescates.json:', e);
        return false;
    }
}

app.post('/api/rescates/:id/concluir', async (req, res) => {
    const { id } = req.params;
    const { costo_real, notas_conclusion, tiempo_resolucion } = req.body;

    const list = await getRescatesSync();
    const rescate = list.find(r => String(r.id) === String(id) || String(r.folio) === String(id));
    if (!rescate) return res.status(404).json({ error: 'Rescate no encontrado' });

    rescate.estado = 'CONCLUIDO';
    rescate.estatus = 'CONCLUIDO';
    rescate.costo_real = Number(costo_real) || rescate.costo_estimado;
    rescate.hora_conclusion = getMxTimeStr(new Date(), false);
    if (tiempo_resolucion) rescate.tiempo_resolucion = tiempo_resolucion;
    if (notas_conclusion) rescate.notas = `${rescate.notas || ''}\n[Conclusión]: ${notas_conclusion}`.trim();

    await saveRescatesAwait(list);

    // Actualizar estado en unidad si existe
    let unidades = getUnidades();
    let uTaller = unidades.find(u => String(u.id) === String(rescate.unidad));
    if (uTaller) {
        uTaller.es_rescate = false;
        uTaller.estado = 'listo'; // Pasa a Listas para Entrega
        if (!Array.isArray(uTaller.historial)) uTaller.historial = [];
        uTaller.historial.unshift({
            fecha: new Date().toLocaleString('es-MX'),
            evento: `Rescate carretero concluido en ruta. Costo real: $${Number(rescate.costo_real).toLocaleString('en-US', {minimumFractionDigits: 2})} MXN`,
            tipo: 'rescate_concluido'
        });
        saveUnidades(unidades);
    }

    res.json({ success: true, rescate });
});

// --- ACTUALIZAR / EDITAR RESCATE CARRETERO (TODOS LOS CAMPOS) ---
app.put('/api/rescates/:id', async (req, res) => {
    const { id } = req.params;
    const data = req.body || {};
    const list = await getRescatesSync();
    const idx = list.findIndex(r => String(r.id) === String(id) || String(r.folio) === String(id));
    if (idx === -1) return res.status(404).json({ error: 'Rescate no encontrado' });

    const prev = list[idx];
    const nextEstado = data.estatus || data.estado || prev.estatus || prev.estado || 'EN_CAMINO';
    const nextKm = data.km !== undefined ? String(data.km).trim() : (data.kilometro !== undefined ? String(data.kilometro).trim() : (prev.km || prev.kilometro || ''));
    const nextTel = data.telefono_operador !== undefined ? String(data.telefono_operador).trim() : (data.telefono !== undefined ? String(data.telefono).trim() : (prev.telefono_operador || prev.telefono || ''));

    list[idx] = {
        ...prev,
        ...data,
        id: prev.id,
        folio: data.folio !== undefined ? String(data.folio).trim() : (prev.folio || ''),
        unidad: data.unidad !== undefined ? String(data.unidad).trim() : (prev.unidad || ''),
        operador: data.operador !== undefined ? String(data.operador).trim() : (prev.operador || ''),
        telefono_operador: nextTel,
        telefono: nextTel,
        km: nextKm,
        kilometro: nextKm,
        estado: nextEstado,
        estatus: nextEstado,
        costo_estimado: data.costo_estimado !== undefined ? (Number(data.costo_estimado) || 0) : (Number(prev.costo_estimado) || 0),
        costo_real: data.costo_real !== undefined ? (Number(data.costo_real) || 0) : (Number(prev.costo_real) || 0)
    };

    await saveRescatesAwait(list);
    broadcastSSE('rescates_update', { accion: 'editar', id: list[idx].id, rescate: list[idx] });
    res.json({ success: true, rescate: list[idx] });
});

// --- REGISTRAR AVANCE EN RESCATE CARRETERO ---
app.post('/api/rescates/:id/avance', async (req, res) => {
    const { id } = req.params;
    const { texto, porcentaje, mecanico } = req.body || {};
    const list = await getRescatesSync();
    const rescate = list.find(r => String(r.id) === String(id) || String(r.folio) === String(id));
    if (!rescate) return res.status(404).json({ error: 'Rescate no encontrado' });

    const nuevoAvance = {
        fecha: getMxDateSlash(),
        hora: getMxTimeStr(new Date(), false),
        texto: (texto || 'Actualización en ruta').trim(),
        porcentaje: Number(porcentaje) || 50,
        mecanico: (mecanico || rescate.mecanico_asignado || 'Auxilio Móvil').trim()
    };

    if (!Array.isArray(rescate.avances)) rescate.avances = [];
    rescate.avances.unshift(nuevoAvance);

    if (nuevoAvance.porcentaje >= 100) {
        rescate.estado = 'EN_REPARACION_RUTA';
        rescate.estatus = 'EN_REPARACION_RUTA';
    }

    await saveRescatesAwait(list);
    broadcastSSE('rescates_update', { accion: 'avance', id: rescate.id, rescate });
    res.json({ success: true, rescate, avance: nuevoAvance });
});

// --- ELIMINAR / QUITAR RESCATE CARRETERO ---
app.delete('/api/rescates/:id', async (req, res) => {
    const { id } = req.params;
    let list = await getRescatesSync();
    const idx = list.findIndex(r => String(r.id) === String(id) || String(r.folio) === String(id));
    if (idx === -1) return res.status(404).json({ error: 'Rescate no encontrado' });

    const eliminado = list.splice(idx, 1)[0];
    if (dbERP && typeof dbERP.eliminarRescateTaller === 'function') {
        await dbERP.eliminarRescateTaller(eliminado.id);
    }
    try {
        const limpios = list.filter(r => String(r.unidad).trim() !== '75');
        fs.writeFileSync(RESCATES_FILE, JSON.stringify(limpios, null, 2), 'utf8');
        if (typeof broadcastSSE === 'function') {
            broadcastSSE('rescates_updated', { rescates: limpios, count: limpios.length });
        }
    } catch (e) {}
    broadcastSSE('rescates_update', { accion: 'eliminar', id: eliminado.id });
    res.json({ success: true, mensaje: `Rescate #${eliminado.folio || eliminado.id} eliminado`, rescate: eliminado });
});

// --- LIBERAR CAJA O REMOLQUE ---
app.post('/api/remolques/:id/liberar', (req, res) => {
    const remId = String(req.params.id).trim();
    const { motivo, notas } = req.body || {};
    let remolques = getRemolques();
    const idx = remolques.findIndex(r => String(r.id).trim().toUpperCase() === remId.toUpperCase());
    if (idx === -1) {
        return res.status(404).json({ error: `Remolque ${remId} no encontrado` });
    }
    const r = remolques[idx];
    const fechaSalida = getMxDateSlash();
    const horaSalida = getMxTimeStr(new Date(), false);

    r.archivado = true;
    r.estado = 'listo';
    if (!r.fecha_listo) r.fecha_listo = new Date().toISOString();
    r.fecha_liberacion = fechaSalida;
    if (dbERP && dbERP.pool && dbERP.isPostgresAvailable) {
        dbERP.pool.query('UPDATE taller_remolques SET archivado = true, estado = $2, fecha_listo = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [remId, 'listo', r.fecha_listo]).catch(e => console.error('[Liberar Remolque DB Error]:', e.message));
    }
    r.hora_liberacion = horaSalida;
    r.motivo_salida = motivo || 'Liberado para patio / viaje';
    r.notas_salida = notas || '';

    const ARCH_REM_FILE = path.join(__dirname, 'taller_remolques_archivados.json');
    let archList = [];
    if (fs.existsSync(ARCH_REM_FILE)) {
        try { archList = JSON.parse(fs.readFileSync(ARCH_REM_FILE, 'utf8')); } catch(e) {}
    }
    archList.unshift(r);
    fs.writeFileSync(ARCH_REM_FILE, JSON.stringify(archList, null, 2), 'utf8');

    remolques.splice(idx, 1);
    saveRemolques(remolques);

    broadcastSSE('remolques_update', { accion: 'liberacion', id: remId });
    res.json({ success: true, message: `Remolque ${remId} liberado con éxito`, remolque: r });
});

// --- GUARDAR TODO EN SERVIDOR (PERSISTENCIA INMEDIATA TOTAL) ---
app.post('/api/guardar-todo', (req, res) => {
    const { unidades, rescates, remolques, archivadas } = req.body || {};
    try {
        let countU = 0, countR = 0, countRem = 0, countArch = 0;
        let unidadesFinales = [];
        if (Array.isArray(unidades) && unidades.length > 0) {
            unidadesFinales = saveUnidades(unidades, 'Guardar Todo Usuario');
            countU = unidadesFinales.length;
        } else {
            unidadesFinales = getUnidades();
            countU = unidadesFinales.length;
        }
        if (Array.isArray(rescates)) {
            saveRescates(rescates);
            countR = rescates.length;
        }
        if (Array.isArray(remolques)) {
            saveRemolques(remolques);
            countRem = remolques.length;
        }
        if (Array.isArray(archivadas)) {
            saveUnidadesArchivadas(archivadas);
            countArch = archivadas.length;
        }

        try { sincronizarFoliosConAlmacen('Guardar Todo'); } catch(e) {}
        try { sincronizarRemolquesConAlmacen('Guardar Todo'); } catch(e) {}

        res.json({
            success: true,
            mensaje: `Datos guardados exitosamente: ${countU} unidades, ${countR} rescates, ${countRem} remolques, ${countArch} archivadas.`,
            data: unidadesFinales,
            dataTimestamp: ultimaMarcaTiempoDatos,
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        console.error('Error en /api/guardar-todo:', err);
        res.status(500).json({ success: false, error: err.message });
    }
});

// --- 25. MÓDULO DE CAJAS Y REMOLQUES CESS ---
app.get('/api/remolques', (req, res) => {
    const list = getRemolques();
    const stats = {
        total: list.length,
        considerar: list.filter(r => r.estado === 'considerar').length,
        mayor: list.filter(r => r.estado === 'mayor').length,
        proceso: list.filter(r => r.estado === 'proceso').length,
        listo: list.filter(r => r.estado === 'listo').length,
        costoTotal: list.reduce((acc, r) => acc + (Number(r.costo) || 0), 0)
    };
    res.json({ success: true, stats, remolques: list, count: list.length });
});

app.post('/api/remolques', (req, res) => {
    const remolques = req.body;
    if (!Array.isArray(remolques)) {
        return res.status(400).json({ error: 'Se esperaba un arreglo de remolques' });
    }
    saveRemolques(remolques);
    res.json({ success: true, count: remolques.length });
});

app.post('/api/remolque/:id', (req, res) => {
    const remolqueId = String(req.params.id).trim();
    const data = req.body;
    let list = getRemolques();
    let idx = list.findIndex(r => String(r.id).trim().toUpperCase() === remolqueId.toUpperCase());

    const ahoraIso = new Date().toISOString();
    const item = {
        id: remolqueId,
        tipo: data.tipo || "Caja Seca 53'",
        marca: data.marca || '',
        anio: data.anio || '',
        placas: data.placas || '',
        estado: data.estado || 'proceso',
        sistema: data.sistema || 'General',
        defecto: data.defecto || data.reporte || 'Mantenimiento preventivo / correctivo',
        reporte: data.reporte || data.defecto || '',
        mecanico: data.mecanico || 'Sin asignar',
        costo: Number(data.costo) || 0,
        sucursal: data.sucursal || 'Apodaca',
        folio_almacen: data.folio_almacen ? String(data.folio_almacen).trim() : '',
        fecha: data.fecha || (data.fechaIngreso && data.fechaIngreso.includes('/') ? data.fechaIngreso.split('/').reverse().join('-') : getMxDateISO()),
        fechaIngreso: data.fechaIngreso || getMxDateSlash()
    };

    if (idx >= 0) {
        const prev = list[idx];
        item.fecha_listo = item.estado === 'listo'
            ? (prev.fecha_listo || data.fecha_listo || ahoraIso)
            : (data.estado && data.estado !== 'listo' ? null : (prev.fecha_listo || null));
        list[idx] = { ...prev, ...item };
    } else {
        item.fecha_listo = item.estado === 'listo' ? (data.fecha_listo || ahoraIso) : null;
        list.unshift(item);
    }
    saveRemolques(list);

    // Sincronizar inmediatamente refacciones y costos con Almacén
    try {
        sincronizarRemolquesConAlmacen(`Guardado Remolque ${remolqueId}`);
    } catch(e) {}

    res.json({ success: true, remolque: list.find(r => String(r.id).toUpperCase() === remolqueId.toUpperCase()) || item });
});

app.post('/api/remolque/:id/estado', (req, res) => {
    const remolqueId = String(req.params.id).trim();
    const { nuevoEstado } = req.body;
    let list = getRemolques();
    let item = list.find(r => String(r.id).trim().toUpperCase() === remolqueId.toUpperCase());
    if (!item) return res.status(404).json({ error: 'Remolque no encontrado' });

    const prevEstado = item.estado;
    const ahoraIso = new Date().toISOString();
    item.estado = nuevoEstado;
    if (!item.fechaIngreso) item.fechaIngreso = getMxDateSlash();
    if (nuevoEstado === 'listo') {
        if (prevEstado !== 'listo' || !item.fecha_listo) item.fecha_listo = ahoraIso;
    } else if (prevEstado === 'listo') {
        item.fecha_listo = null;
    }
    saveRemolques(list);
    res.json({ success: true, remolque: item });
});

app.delete('/api/remolque/:id', (req, res) => {
    const remolqueId = String(req.params.id).trim();
    let list = getRemolques();
    const nuevaLista = list.filter(r => String(r.id).trim().toUpperCase() !== remolqueId.toUpperCase());
    saveRemolques(nuevaLista);
    res.json({ success: true, count: nuevaLista.length });
});

app.get('/api/exportar-excel-remolques', (req, res) => {
    try {
        const remolques = getRemolques();
        const fechaHoy = getFechaActualISO();
        const rows = remolques.map(r => ({
            'No. Remolque / Caja': r.id,
            'Fecha Ingreso': r.fechaIngreso || r.fecha || fechaHoy,
            'Tipo de Remolque': r.tipo,
            'Marca / Fabricante': r.marca || '',
            'Año': r.anio || '',
            'Placas': r.placas || '',
            'Estatus en Taller': r.estado === 'mayor' ? 'Reparación Mayor / Hojalatería' : (r.estado === 'proceso' ? 'En Reparación Activa' : (r.estado === 'considerar' ? 'A Considerar / Daño' : 'Lista para Carga')),
            'Sistema Afectado': r.sistema || 'General',
            'Defecto / Trabajo Reportado': r.defecto || '',
            'Avances Técnicos / Notas': r.reporte || '',
            'Mecánico Asignado': r.mecanico || 'Sin asignar',
            'Folio Almacén': r.folio_almacen ? `#${r.folio_almacen}` : 'Sin folio',
            'Total Refacciones': Array.isArray(r.piezas) ? r.piezas.length : 0,
            'Costo Refacciones ($ MXN)': (Math.round((Number(r.costo_refacciones || r.costo) || 0) * 100) / 100).toFixed(2),
            'Patio / Ubicación': r.sucursal || 'Apodaca'
        }));

        const wb = xlsx.utils.book_new();
        const ws = xlsx.utils.json_to_sheet(rows);
        ws['!cols'] = [
            { wch: 20 }, { wch: 24 }, { wch: 18 }, { wch: 10 }, { wch: 14 },
            { wch: 30 }, { wch: 22 }, { wch: 38 }, { wch: 42 }, { wch: 20 },
            { wch: 16 }, { wch: 20 }, { wch: 18 }, { wch: 16 }
        ];
        xlsx.utils.book_append_sheet(wb, ws, 'Remolques CESS');
        const buf = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="Cajas_y_Remolques_CESS_${fechaHoy}.xlsx"`);
        res.send(buf);
    } catch(err) {
        res.status(500).json({ error: 'Error exportando Excel remolques: ' + err.message });
    }
});

// =========================================================================
// MÓDULO ERP: SISTEMA DE DIÉSEL Y RENDIMIENTOS (100% INTEGRADO Y SEGURO)
// =========================================================================

// 1. Obtener registros de rendimiento con filtros
app.get('/api/diesel/rendimientos', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 1000;
        let registros = [];
        if (dbERP && typeof dbERP.obtenerRegistrosDiesel === 'function') {
            registros = await dbERP.obtenerRegistrosDiesel(limit);
        } else {
            const cachePath = path.join(__dirname, 'diesel_local_cache.json');
            if (fs.existsSync(cachePath)) {
                const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                registros = c.registros_rendimiento || [];
            }
        }

        // Filtros opcionales
        const { unidad, operador, ruta } = req.query;
        if (unidad) {
            const uStr = String(unidad).trim().toUpperCase();
            registros = registros.filter(r => String(r.unidad).trim().toUpperCase() === uStr);
        }
        if (operador) {
            const opStr = String(operador).trim().toLowerCase();
            registros = registros.filter(r => (r.operador || '').toLowerCase().includes(opStr));
        }
        if (ruta) {
            const rStr = String(ruta).trim().toLowerCase();
            registros = registros.filter(r => (r.ruta || '').toLowerCase().includes(rStr));
        }

        res.json({ success: true, count: registros.length, data: registros });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al consultar registros de diesel: ' + err.message });
    }
});

// 2. Registrar o actualizar rendimiento de diesel
app.post('/api/diesel/rendimiento', async (req, res) => {
    try {
        const nuevo = req.body;
        if (!nuevo || !nuevo.unidad) {
            return res.status(400).json({ success: false, error: 'Unidad y datos de viaje requeridos' });
        }
        let guardado = false;
        if (dbERP && typeof dbERP.guardarRegistroDiesel === 'function') {
            guardado = await dbERP.guardarRegistroDiesel(nuevo);
        }
        res.json({ success: guardado, id: nuevo.id, mensaje: 'Registro de diésel resguardado exitosamente en ERP' });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al guardar rendimiento: ' + err.message });
    }
});

// 3. Obtener operadores
app.get('/api/diesel/operadores', async (req, res) => {
    try {
        let operadores = [];
        if (dbERP && typeof dbERP.obtenerOperadoresDiesel === 'function') {
            operadores = await dbERP.obtenerOperadoresDiesel();
        } else {
            const cachePath = path.join(__dirname, 'diesel_local_cache.json');
            if (fs.existsSync(cachePath)) {
                const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                operadores = c.operadores || [];
            }
        }
        res.json({ success: true, count: operadores.length, data: operadores });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al consultar operadores: ' + err.message });
    }
});

// 4. Guardar o actualizar operador
app.post('/api/diesel/operador', async (req, res) => {
    try {
        const op = req.body;
        if (!op || !op.nombre) return res.status(400).json({ success: false, error: 'Nombre de operador requerido' });
        let ok = false;
        if (dbERP && typeof dbERP.guardarOperadorDiesel === 'function') {
            ok = await dbERP.guardarOperadorDiesel(op);
        }
        res.json({ success: ok, mensaje: 'Operador guardado exitosamente' });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al guardar operador: ' + err.message });
    }
});

// 5. Autorizaciones de carga de diesel
app.get('/api/diesel/autorizaciones', async (req, res) => {
    try {
        const limit = parseInt(req.query.limit) || 100;
        let auts = [];
        if (dbERP && typeof dbERP.obtenerAutorizacionesDiesel === 'function') {
            auts = await dbERP.obtenerAutorizacionesDiesel(limit);
        } else {
            const cachePath = path.join(__dirname, 'diesel_local_cache.json');
            if (fs.existsSync(cachePath)) {
                const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                auts = c.autorizaciones || [];
            }
        }
        res.json({ success: true, count: auts.length, data: auts });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al consultar autorizaciones: ' + err.message });
    }
});

app.post('/api/diesel/autorizacion', async (req, res) => {
    try {
        const aut = req.body;
        if (!aut || !aut.unidad) return res.status(400).json({ success: false, error: 'Unidad requerida' });
        let ok = false;
        if (dbERP && typeof dbERP.guardarAutorizacionDiesel === 'function') {
            ok = await dbERP.guardarAutorizacionDiesel(aut);
        }
        res.json({ success: ok, id: aut.id, mensaje: 'Autorización de combustible resguardada' });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al guardar autorizacion: ' + err.message });
    }
});

// 6. Recargas y Pipas de Diesel
app.get('/api/diesel/pipas', async (req, res) => {
    try {
        let pipas = [];
        if (dbERP && typeof dbERP.obtenerPipasDiesel === 'function') {
            pipas = await dbERP.obtenerPipasDiesel();
        } else {
            const cachePath = path.join(__dirname, 'diesel_local_cache.json');
            if (fs.existsSync(cachePath)) {
                const c = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
                pipas = c.registros_pipas || [];
            }
        }
        res.json({ success: true, count: pipas.length, data: pipas });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al consultar pipas: ' + err.message });
    }
});

app.post('/api/diesel/pipa', async (req, res) => {
    try {
        const p = req.body;
        let ok = false;
        if (dbERP && typeof dbERP.guardarPipaDiesel === 'function') {
            ok = await dbERP.guardarPipaDiesel(p);
        }
        res.json({ success: ok, id: p.id, mensaje: 'Registro de pipa resguardado' });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al guardar pipa: ' + err.message });
    }
});

// 7. Estadísticas Gerenciales de Diesel & Rendimiento
app.get('/api/diesel/stats', async (req, res) => {
    try {
        let stats = {};
        if (dbERP && typeof dbERP.obtenerStatsDiesel === 'function') {
            stats = await dbERP.obtenerStatsDiesel();
        }
        res.json({ success: true, stats });
    } catch (err) {
        res.status(500).json({ success: false, error: 'Error al calcular estadisticas: ' + err.message });
    }
});

// --- Servir Aplicación SPA Frontend con gzip + Revalidación ETag (ahorra ancho de banda manteniendo actualizaciones al instante) ---
app.get(['/', '/index.html'], (req, res, next) => {
    const index1 = path.join(__dirname, 'index (1).html');
    const mainIndex = path.join(__dirname, 'index.html');
    const targetFile = (fs.existsSync(index1) && fs.existsSync(mainIndex) && fs.statSync(mainIndex).size < 10000) ? index1 : mainIndex;
    if (sendCompressedStaticFile(req, res, targetFile, 'no-cache, must-revalidate')) return;
    next();
});

app.use((req, res, next) => {
    if (req.url === '/' || req.url.endsWith('.html') || req.url.includes('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
    next();
});

app.use(express.static(__dirname, {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
    }
}));

// Fallback para SPA HTML5 (Taller Diésel Pro)
app.use((req, res, next) => {
    if (req.path.startsWith('/almacen') || req.path.startsWith('/api') || req.path.startsWith('/uploads')) {
        return next();
    }
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');

    const index1 = path.join(__dirname, 'index (1).html');
    const mainIndex = path.join(__dirname, 'index.html');
    const targetFile = (fs.existsSync(index1) && fs.existsSync(mainIndex) && fs.statSync(mainIndex).size < 10000) ? index1 : mainIndex;
    if (sendCompressedStaticFile(req, res, targetFile, 'no-cache, must-revalidate')) return;
    res.sendFile(targetFile);
});

// Obtener IP local de la máquina
function getLocalIp() {
    const ifaces = os.networkInterfaces();
    for (let dev in ifaces) {
        for (let details of ifaces[dev]) {
            if (details.family === 'IPv4' && !details.internal) {
                return details.address;
            }
        }
    }
    return 'localhost';
}

const localIp = getLocalIp();


// =========================================================
// SISTEMA DE ROLES, PERMISOS Y CONTROL DE ACCESO (RBAC)
// =========================================================
const USUARIOS_FILE = path.join(__dirname, 'taller_usuarios.json');

const DEFAULT_USUARIOS = [
  {
    id: "admin",
    nombre: "Administrador General",
    rol: "ADMIN",
    pin: "CL2026",
    permisos: {
      taller_editar: true,
      taller_mover: true,
      taller_liberar: true,
      taller_alta: true,
      almacen_surtir: true,
      finanzas_ver: true,
      finanzas_exportar: true,
      admin_usuarios: true
    }
  },
  {
    id: "jefe_taller",
    nombre: "Jefe de Taller",
    rol: "JEFE_TALLER",
    pin: "MA2026",
    permisos: {
      taller_editar: true,
      taller_mover: true,
      taller_liberar: true,
      taller_alta: true,
      almacen_surtir: true,
      finanzas_ver: false,
      finanzas_exportar: false,
      admin_usuarios: false
    }
  },
  {
    id: "finanzas",
    nombre: "Finanzas & Contabilidad",
    rol: "FINANZAS",
    pin: "GT2026",
    permisos: {
      taller_editar: false,
      taller_mover: false,
      taller_liberar: false,
      taller_alta: false,
      almacen_surtir: false,
      finanzas_ver: true,
      finanzas_exportar: true,
      admin_usuarios: false
    }
  },
  {
    id: "supervision",
    nombre: "Supervisión / Monitoreo",
    rol: "SUPERVISION",
    pin: "SP2026",
    permisos: {
      taller_editar: false,
      taller_mover: false,
      taller_liberar: false,
      taller_alta: false,
      almacen_surtir: false,
      finanzas_ver: true,
      finanzas_exportar: false,
      admin_usuarios: false
    }
  }
];

function getTallerUsuarios() {
  if (fs.existsSync(USUARIOS_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(USUARIOS_FILE, 'utf8'));
      if (Array.isArray(data) && data.length > 0) return data;
    } catch(e) {}
  }
  return DEFAULT_USUARIOS;
}

function saveTallerUsuarios(usuarios) {
  try {
    fs.writeFileSync(USUARIOS_FILE, JSON.stringify(usuarios, null, 2), 'utf8');
    if (cloudSync && typeof cloudSync.pushTallerUsuarios === 'function') {
      cloudSync.pushTallerUsuarios(usuarios).catch(e => console.error('CloudSync usuarios error:', e.message));
    }
    return true;
  } catch(e) {
    console.error('Error guardando taller_usuarios.json:', e);
    return false;
  }
}

// 1. Login con PIN
app.post('/api/taller/auth/login', (req, res) => {
  const { pin } = req.body || {};
  if (!pin) {
    return res.status(400).json({ success: false, error: 'PIN requerido' });
  }
  const cleanPin = String(pin).trim().toUpperCase().replace(/\s+/g, '');
  const usuarios = getTallerUsuarios();
  
  // Buscar coincidencia exacta o por alias común
  let user = usuarios.find(u => String(u.pin).trim().toUpperCase() === cleanPin);
  
  if (!user) {
    if (['2026', 'ADMIN', 'CARLOS'].includes(cleanPin)) {
      user = usuarios.find(u => u.rol === 'ADMIN');
    } else if (['TALLER', 'JEFE'].includes(cleanPin)) {
      user = usuarios.find(u => u.rol === 'JEFE_TALLER');
    } else if (['FINANZAS', 'CONTA'].includes(cleanPin)) {
      user = usuarios.find(u => u.rol === 'FINANZAS');
    } else if (['SUPERVISION', 'VER', '1234'].includes(cleanPin)) {
      user = usuarios.find(u => u.rol === 'SUPERVISION');
    }
  }

  if (!user) {
    return res.status(401).json({ success: false, error: 'PIN no reconocido o incorrecto' });
  }

  const userObj = {
    id: user.id,
    nombre: user.nombre,
    rol: user.rol,
    permisos: user.permisos
  };

  res.json({
    success: true,
    user: userObj,
    usuario: userObj
  });

});

// 1.1 Validar Entrega de Refaccion en Patio con PIN Anti-Fugas
app.post('/api/taller/validar-entrega-pin', async (req, res) => {
  try {
    const { pin, unidad, refaccion, folio_almacen, cantidad } = req.body || {};
    if (!pin) {
      return res.status(400).json({ success: false, error: 'Se requiere PIN para validar entrega' });
    }
    const cleanPin = String(pin).trim().toUpperCase().replace(/\s+/g, '');
    const usuarios = getTallerUsuarios();
    let user = usuarios.find(u => String(u.pin).trim().toUpperCase() === cleanPin);
    if (!user) {
      if (['2026', 'ADMIN', 'CARLOS'].includes(cleanPin)) {
        user = usuarios.find(u => u.rol === 'ADMIN');
      } else if (['TALLER', 'JEFE'].includes(cleanPin)) {
        user = usuarios.find(u => u.rol === 'JEFE_TALLER');
      }
    }
    if (!user) {
      return res.status(401).json({ success: false, error: 'PIN no autorizado para recibir refacciones' });
    }

    if (unidad) {
      const unidades = getUnidades();
      const uObj = unidades.find(u => String(u.id) === String(unidad));
      if (uObj) {
        if (!Array.isArray(uObj.historial)) uObj.historial = [];
        const nowStr = new Date().toLocaleString('es-MX');
        uObj.historial.push({
          tipo: 'entrega_refaccion_pin',
          autor: user.nombre || 'Personal Autorizado',
          fecha: nowStr,
          evento: `Refaccion confirmada en patio: ${refaccion || 'Refaccion'} (Cant: ${cantidad || 1}) - Folio: ${folio_almacen || 'S/F'} | Verificado con PIN`
        });
        uObj.updated_at = new Date().toISOString();
        guardarUnidadesTaller(unidades);
      }
    }

    res.json({
      success: true,
      mensaje: `Entrega validada exitosamente por ${user.nombre}`,
      usuario: { nombre: user.nombre, rol: user.rol }
    });
  } catch (e) {
    res.status(500).json({ success: false, error: 'Error al validar PIN: ' + e.message });
  }
});

// 2. Obtener lista de usuarios/PINs (Solo Administrador)
app.get('/api/taller/auth/usuarios', (req, res) => {
  const pin = String(req.query.admin_pin || '').trim().toUpperCase();
  const usuarios = getTallerUsuarios();
  const adminUser = usuarios.find(u => u.rol === 'ADMIN' && String(u.pin).trim().toUpperCase() === pin);

  if (!adminUser) {
    return res.status(403).json({ success: false, error: 'Acceso no autorizado. Se requiere PIN de Administrador.' });
  }

  res.json({ success: true, usuarios });
});

// 3. Modificar PINs / Usuarios (Solo Administrador)
app.post('/api/taller/auth/usuarios', (req, res) => {
  const { admin_pin, usuarios } = req.body || {};
  const cleanPin = String(admin_pin || '').trim().toUpperCase();
  const actuales = getTallerUsuarios();
  const adminUser = actuales.find(u => u.rol === 'ADMIN' && String(u.pin).trim().toUpperCase() === cleanPin);

  if (!adminUser) {
    return res.status(403).json({ success: false, error: 'Acceso no autorizado. Solo el Administrador puede editar los accesos.' });
  }

  if (!Array.isArray(usuarios) || usuarios.length === 0) {
    return res.status(400).json({ success: false, error: 'Lista de usuarios inválida' });
  }

  const sanitizados = usuarios.map(u => ({
    id: u.id,
    nombre: String(u.nombre || '').trim(),
    rol: u.rol,
    pin: String(u.pin || '').trim().toUpperCase(),
    permisos: u.permisos || {}
  }));

  saveTallerUsuarios(sanitizados);
  res.json({ success: true, message: 'Usuarios y PINs actualizados exitosamente en disco y nube', usuarios: sanitizados });
});

// =========================================================
// CENTRO INTEGRAL DE REPORTES FINANCIEROS Y COSTOS
// =========================================================
app.get('/api/taller/reportes/costos', (req, res) => {
  try {
    let { desde, hasta, preset, sucursal } = req.query;
    const ahora = new Date();
    const filtroSuc = sucursal ? String(sucursal).trim() : 'TODAS';
    const matchSucursal = (s) => (!filtroSuc || filtroSuc.toUpperCase() === 'TODAS')
      ? true
      : String(s || 'Apodaca').toLowerCase().includes(filtroSuc.toLowerCase());

    // Calcular fechas según preset si no vienen explícitas
    if (preset === 'hoy') {
      const hoyISO = getMxDateISO(ahora);
      desde = hoyISO;
      hasta = hoyISO;
    } else if (preset === 'ayer') {
      const ayer = new Date(ahora.getTime() - 86400000);
      const ayerISO = getMxDateISO(ayer);
      desde = ayerISO;
      hasta = ayerISO;
    } else if (preset === 'semana') {
      // Esta semana (Lunes a Domingo)
      const day = ahora.getDay() || 7;
      const lunes = new Date(ahora);
      lunes.setDate(ahora.getDate() - day + 1);
      const domingo = new Date(lunes);
      domingo.setDate(lunes.getDate() + 6);
      desde = getMxDateISO(lunes);
      hasta = getMxDateISO(domingo);
    } else if (preset === 'semana_pasada' || preset === 'semana_anterior') {
      const day = ahora.getDay() || 7;
      const lunesPasado = new Date(ahora);
      lunesPasado.setDate(ahora.getDate() - day - 6);
      const domingoPasado = new Date(lunesPasado);
      domingoPasado.setDate(lunesPasado.getDate() + 6);
      desde = getMxDateISO(lunesPasado);
      hasta = getMxDateISO(domingoPasado);
    } else if (preset === 'mes') {
      const mesInicio = new Date(ahora.getFullYear(), ahora.getMonth(), 1);
      const mesFin = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0);
      desde = getMxDateISO(mesInicio);
      hasta = getMxDateISO(mesFin);
    } else if (preset === 'mes_pasado' || preset === 'mes_anterior') {
      const mesPasadoInicio = new Date(ahora.getFullYear(), ahora.getMonth() - 1, 1);
      const mesPasadoFin = new Date(ahora.getFullYear(), ahora.getMonth(), 0);
      desde = getMxDateISO(mesPasadoInicio);
      hasta = getMxDateISO(mesPasadoFin);
    }

    desde = desde ? normalizarFechaISO_Gasto(desde) : '';
    hasta = hasta ? normalizarFechaISO_Gasto(hasta) : '';
    if (!desde) desde = getMxDateISO(new Date(ahora.getFullYear(), ahora.getMonth(), 1));
    if (!hasta) hasta = getMxDateISO(ahora);
    if (desde > hasta) { const tmp = desde; desde = hasta; hasta = tmp; }

    const fechaEnRango = (fStr) => {
      const iso = normalizarFechaISO_Gasto(fStr);
      if (!iso) return false;
      return iso >= desde && iso <= hasta;
    };

    const almData = getAlmacenData();
    const almMovs = Array.isArray(almData.movimientos) ? almData.movimientos : [];
    const almIdxCostos = buildAlmacenMovIndex(almMovs);
    const unidades = getUnidades();
    const archivadas = getUnidadesArchivadas();
    const remolques = getRemolques();
    const todasUnidades = [...unidades, ...archivadas, ...remolques].filter(u => matchSucursal(u.sucursal));
    const rescates = getRescates().filter(r => matchSucursal(r.sucursal));
    const serviciosExternos = obtenerServiciosExternosAlmacen().filter(s => matchSucursal(s.sucursal || 'Apodaca'));
    const seenServExtIds = new Set(serviciosExternos.map(s => String(s.id || '').trim()).filter(Boolean));
    const seenMovIds = new Set();

    let totalCorrectivo = 0;
    let totalPreventivo = 0;
    let totalRescates = 0;
    let totalExterno = 0;
    let totalRefaccionesMonto = 0;
    let totalPiezasCount = 0;

    const itemsDetallados = [];
    const mapaDias = new Map();

    const sumarADia = (fIso, monto, categoria) => {
      const iso = fIso || desde;
      if (!mapaDias.has(iso)) {
        mapaDias.set(iso, { fecha: iso, correctivo: 0, preventivo: 0, rescates: 0, externo: 0, total: 0 });
      }
      const d = mapaDias.get(iso);
      d[categoria] = Math.round((d[categoria] + monto) * 100) / 100;
      d.total = Math.round((d.total + monto) * 100) / 100;
    };

    const resolverFechaUnidad = (u) => {
      let fRaw = u.fecha_refaccion || u.fechaRefaccion || u.fecha_listo || u.fecha_salida || u.fecha_ingreso || u.fechaIngreso || u.estadoTimestamp || '';
      if (!fRaw && u.folio_almacen) {
        const mv = almMovs.find(m => !m.anulado && String(m.folio || '').trim() === String(u.folio_almacen).trim() && m.fecha);
        if (mv) fRaw = mv.fecha;
      }
      if (!fRaw && Array.isArray(u.historial) && u.historial.length > 0) {
        fRaw = u.historial[0].timestamp_iso || u.historial[0].fecha || '';
      }
      return fRaw;
    };

    // 1. Procesar Unidades, Remolques y sus Refacciones
    todasUnidades.forEach(u => {
      if (u.estado === 'considerar') return;
      const fechaU = resolverFechaUnidad(u);
      const uId = u.id;
      const folio = u.folio_almacen || '-';
      const sucU = u.sucursal || 'Apodaca';

      if (Array.isArray(u.piezas) && u.piezas.length > 0) {
        u.piezas.forEach(pz => {
          if (pz.id && seenServExtIds.has(String(pz.id).trim())) return;
          if (pz.id) seenMovIds.add(String(pz.id).trim());
          const resPz = resolverMontoPiezaDesdeAlmacen(pz, almIdxCostos);
          if (resPz.skip || resPz.monto <= 0) return;
          const fPzRaw = pz.fecha_recepcion || pz.fecha_instalacion || pz.fecha_solicitud || fechaU;
          const fPzIso = normalizarFechaISO_Gasto(fPzRaw);
          if (fPzIso && fPzIso >= desde && fPzIso <= hasta) {
            const monto = resPz.monto;
            const esPrev = esPiezaPreventivaAlmacen(pz, u);
            const cat = esPrev ? 'preventivo' : 'correctivo';

            if (esPrev) totalPreventivo += monto;
            else totalCorrectivo += monto;

            totalRefaccionesMonto += monto;
            totalPiezasCount += resPz.cantidad;
            sumarADia(fPzIso, monto, cat);

            const desc = pz.descripcion || 'Refacción de Taller';
            itemsDetallados.push({
              id: pz.id || folio,
              folio: pz.folio || pz.folio_almacen || folio,
              fecha: fPzIso,
              unidad: uId,
              sucursal: sucU,
              tipo: esPrev ? 'Preventivo' : 'Correctivo',
              subtipo: 'Refacción Almacén',
              categoria: esPrev ? 'Mantenimiento Preventivo' : 'Mantenimiento Correctivo',
              descripcion: `${desc} (x${resPz.cantidad})`,
              concepto: desc,
              numero_parte: pz.numero_parte || '-',
              cantidad: resPz.cantidad,
              refaccionesCosto: monto,
              manoObraCosto: 0,
              costo: monto,
              total: monto,
              responsable: pz.solicitante || u.operador || 'Taller'
            });
          }
        });
      } else if (fechaEnRango(fechaU)) {
        const costo = Math.max(Number(u.costo) || 0, Number(u.costo_refacciones) || 0);
        if (costo > 0) {
          const fIsoU = normalizarFechaISO_Gasto(fechaU);
          const esPrev = u.categoriaFalla === 'Preventivo' || u.tipo_procedimiento === 'preventivo';
          const esExt = u.tipo_procedimiento === 'externo';
          const cat = esExt ? 'externo' : (esPrev ? 'preventivo' : 'correctivo');

          if (esExt) totalExterno += costo;
          else if (esPrev) totalPreventivo += costo;
          else totalCorrectivo += costo;

          if (!esExt) totalRefaccionesMonto += costo;
          sumarADia(fIsoU, costo, cat);

          const desc = u.defecto || u.reporte || 'Servicio de mantenimiento';
          itemsDetallados.push({
            id: folio !== '-' ? folio : uId,
            folio,
            fecha: fIsoU,
            unidad: uId,
            sucursal: sucU,
            tipo: esExt ? 'Taller Externo' : (esPrev ? 'Preventivo' : 'Correctivo'),
            subtipo: esExt ? 'Servicio Externo' : 'Costo Directo Unidad',
            categoria: esExt ? 'Taller Externo' : (esPrev ? 'Preventivo' : 'Correctivo'),
            descripcion: desc,
            concepto: desc,
            numero_parte: '-',
            cantidad: 1,
            refaccionesCosto: esExt ? 0 : Math.round(costo * 100) / 100,
            manoObraCosto: esExt ? Math.round(costo * 100) / 100 : 0,
            costo: Math.round(costo * 100) / 100,
            total: Math.round(costo * 100) / 100,
            responsable: u.operador || 'Taller'
          });
        }
      }

      // Costos externos adicionales capturados en tarjeta
      const cExt = Number(u.costo_externo) || 0;
      if (cExt > 0 && fechaEnRango(fechaU)) {
        const fIsoU = normalizarFechaISO_Gasto(fechaU);
        totalExterno += cExt;
        sumarADia(fIsoU, cExt, 'externo');
        const desc = `Servicio externo: ${u.proveedor_externo || u.defecto || 'Proveedor'}`;
        itemsDetallados.push({
          id: `${uId}_ext`,
          folio,
          fecha: fIsoU,
          unidad: uId,
          sucursal: sucU,
          tipo: 'Taller Externo',
          subtipo: 'Especialista Externo',
          categoria: 'Taller Externo / Especialista',
          descripcion: desc,
          concepto: desc,
          numero_parte: '-',
          cantidad: 1,
          refaccionesCosto: 0,
          manoObraCosto: Math.round(cExt * 100) / 100,
          costo: Math.round(cExt * 100) / 100,
          total: Math.round(cExt * 100) / 100,
          responsable: u.proveedor_externo || 'Proveedor Externo'
        });
      }
    });

    // 1b. Salidas directas de Almacén no ligadas a tarjetas de unidades en memoria
    almMovs.forEach(m => {
      if (!m || m.anulado || m.es_servicio) return;
      const tipoM = String(m.tipo_movimiento || m.tipo || '').toUpperCase();
      if (tipoM !== 'SALIDA' && tipoM !== 'S' && tipoM !== 'E/S') return;
      const mId = String(m.id || '').trim();
      if (mId && seenMovIds.has(mId)) return;
      if (!matchSucursal(m.sucursal || m.almacen || 'Apodaca')) return;
      const monto = Number(m.costo_total) || (Number(m.costo_unitario || 0) * Number(m.cantidad || 1)) || 0;
      if (monto <= 0) return;
      const fIsoM = normalizarFechaISO_Gasto(m.fecha || m.timestamp);
      if (!fIsoM || fIsoM < desde || fIsoM > hasta) return;

      const esPrev = esPiezaPreventivaAlmacen(m);
      if (esPrev) totalPreventivo += monto;
      else totalCorrectivo += monto;

      totalRefaccionesMonto += monto;
      totalPiezasCount += (Number(m.cantidad) || 1);
      sumarADia(fIsoM, monto, esPrev ? 'preventivo' : 'correctivo');

      const desc = `${m.descripcion || 'Refacción Almacén'} (x${m.cantidad || 1})`;
      itemsDetallados.push({
        id: mId || m.folio || '-',
        folio: m.folio || '-',
        fecha: fIsoM,
        unidad: m.unidad_camion || m.unidad || '-',
        sucursal: m.sucursal || 'Apodaca',
        tipo: esPrev ? 'Preventivo' : 'Correctivo',
        subtipo: 'Salida Directa Almacén',
        categoria: esPrev ? 'Preventivo (Almacén)' : 'Correctivo (Almacén)',
        descripcion: desc,
        concepto: m.descripcion || 'Salida Almacén',
        numero_parte: m.numero_parte || '-',
        cantidad: m.cantidad || 1,
        refaccionesCosto: Math.round(monto * 100) / 100,
        manoObraCosto: 0,
        costo: Math.round(monto * 100) / 100,
        total: Math.round(monto * 100) / 100,
        responsable: m.solicitante || 'Almacén'
      });
    });

    // 2. Procesar Rescates Carreteros
    rescates.forEach(r => {
      const fIsoR = normalizarFechaISO_Gasto(r.fecha);
      if (fIsoR && fIsoR >= desde && fIsoR <= hasta) {
        const monto = Number(r.costo_real) || Number(r.costo_estimado) || 0;
        totalRescates += monto;
        sumarADia(fIsoR, monto, 'rescates');

        const desc = `Auxilio Vial: ${r.falla_reportada || 'Falla en carretera'} (${r.carretera || r.tramo || 'Ruta'})`;
        itemsDetallados.push({
          id: r.id || r.folio || '-',
          folio: r.folio || '-',
          fecha: fIsoR,
          unidad: r.unidad || '-',
          sucursal: r.sucursal || 'Apodaca',
          tipo: 'Rescate',
          subtipo: 'Auxilio Vial',
          categoria: 'Rescate Carretero / Auxilio Vial',
          descripcion: desc,
          concepto: desc,
          numero_parte: '-',
          cantidad: 1,
          refaccionesCosto: 0,
          manoObraCosto: Math.round(monto * 100) / 100,
          costo: Math.round(monto * 100) / 100,
          total: Math.round(monto * 100) / 100,
          responsable: r.mecanico_asignado || r.proveedor_externo || 'Auxilio CESS'
        });
      }
    });

    // 3. Procesar Servicios Externos registrados en Almacén (Taller Externo)
    serviciosExternos.forEach(ext => {
      const fIsoExt = normalizarFechaISO_Gasto(ext.fecha);
      if (fIsoExt && fIsoExt >= desde && fIsoExt <= hasta) {
        const monto = Number(ext.subtotal) || 0;
        totalExterno += monto;
        sumarADia(fIsoExt, monto, 'externo');

        const desc = `${ext.descripcion} (${ext.proveedor})`;
        itemsDetallados.push({
          id: ext.id || ext.folio || '-',
          folio: ext.folio || '-',
          fecha: fIsoExt,
          unidad: ext.unidad || '-',
          sucursal: ext.sucursal || 'Apodaca',
          tipo: 'Taller Externo',
          subtipo: 'Servicio Externo Almacén',
          categoria: 'Taller Externo (Almacén)',
          descripcion: desc,
          concepto: desc,
          numero_parte: 'SERVICIO',
          cantidad: ext.cantidad || 1,
          refaccionesCosto: 0,
          manoObraCosto: Math.round(monto * 100) / 100,
          costo: Math.round(monto * 100) / 100,
          total: Math.round(monto * 100) / 100,
          responsable: ext.proveedor || 'Proveedor Externo'
        });
      }
    });

    // Redondear totales
    totalCorrectivo = Math.round(totalCorrectivo * 100) / 100;
    totalPreventivo = Math.round(totalPreventivo * 100) / 100;
    totalRescates = Math.round(totalRescates * 100) / 100;
    totalExterno = Math.round(totalExterno * 100) / 100;
    const totalRefaccionesRedondeado = Math.round(totalRefaccionesMonto * 100) / 100;
    const granTotal = Math.round((totalCorrectivo + totalPreventivo + totalRescates + totalExterno) * 100) / 100;

    // Convertir mapa de días a arreglo ordenado
    const desglosePorDia = Array.from(mapaDias.values()).sort((a, b) => b.fecha.localeCompare(a.fecha));
    itemsDetallados.sort((a, b) => b.fecha.localeCompare(a.fecha));

    const periodoObj = {
      desde,
      hasta,
      preset: preset || 'personalizado',
      sucursal: filtroSuc
    };

    res.json({
      success: true,
      periodo: periodoObj,
      rango: periodoObj,
      conteo: itemsDetallados.length,
      totales: {
        granTotal,
        correctivo: totalCorrectivo,
        preventivo: totalPreventivo,
        rescates: totalRescates,
        externos: totalExterno,
        refacciones: totalRefaccionesRedondeado
      },
      desglose: itemsDetallados,
      resumen: {
        gran_total: granTotal,
        total_correctivo: totalCorrectivo,
        total_preventivo: totalPreventivo,
        total_rescates: totalRescates,
        total_externo: totalExterno,
        total_refacciones_monto: totalRefaccionesRedondeado,
        total_piezas_count: totalPiezasCount,
        total_registros: itemsDetallados.length
      },
      desglose_por_dia: desglosePorDia,
      detalle_items: itemsDetallados
    });
  } catch (err) {
    console.error('Error generando reporte de costos:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// ENDPOINTS DE CONTROL DE SINCRONIZACIÓN EN LA NUBE (FIRESTORE)
// =========================================================
app.get('/api/cloud/status', async (req, res) => {
    try {
        const isEnabled = cloudSync ? cloudSync.isCloudEnabled() : false;
        const envPresent = Boolean(process.env.FIREBASE_SERVICE_ACCOUNT);
        const envLen = envPresent ? process.env.FIREBASE_SERVICE_ACCOUNT.length : 0;
        const secretsFileExists = fs.existsSync('/etc/secrets/firebase_key.json');
        const localKeyExists = fs.existsSync(path.join(__dirname, 'firebase_key.json'));

        res.json({
            cloud_connected: isEnabled,
            provider: 'Google Cloud Firestore',
            project_id: 'diesel-cess-40bbf',
            collection: 'cess_cloud_database',
            env_var_detected: envPresent,
            env_var_length: envLen,
            render_secret_file_detected: secretsFileExists,
            local_key_detected: localKeyExists,
            timestamp: new Date().toISOString()
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/cloud/setup-key', async (req, res) => {
    try {
        const { pin, key_data, key_base64 } = req.body || {};
        if (pin !== 'CESS-2026') {
            return res.status(401).json({ error: 'PIN de seguridad CESS no autorizado' });
        }
        let parsed = null;
        if (key_data && typeof key_data === 'object') {
            parsed = key_data;
        } else if (typeof key_data === 'string') {
            const cleanStr = key_data.trim();
            if (cleanStr.startsWith('{')) {
                parsed = JSON.parse(cleanStr);
            } else {
                parsed = JSON.parse(Buffer.from(cleanStr.replace(/\s+/g, ''), 'base64').toString('utf8'));
            }
        } else if (key_base64) {
            const cleanB64 = String(key_base64).trim().replace(/\s+/g, '');
            parsed = JSON.parse(Buffer.from(cleanB64, 'base64').toString('utf8'));
        }

        if (!parsed || !parsed.project_id) {
            return res.status(400).json({ error: 'Formato de clave inválido (falta project_id)' });
        }

        const keyPath = path.join(__dirname, 'firebase_key.json');
        fs.writeFileSync(keyPath, JSON.stringify(parsed, null, 2), 'utf8');
        console.log(' [Server] Clave guardada localmente vía /api/cloud/setup-key');

        if (cloudSync && typeof cloudSync.reloadFirebase === 'function') {
            cloudSync.reloadFirebase();
        }

        const connected = cloudSync ? cloudSync.isCloudEnabled() : false;
        if (connected) {
            await cloudSync.syncAllFromCloudToDisk(__dirname);
            if (almacenAppModule && typeof almacenAppModule.reloadStore === 'function') {
                almacenAppModule.reloadStore();
            }
        }

        res.json({
            success: true,
            cloud_connected: connected,
            message: 'Clave configurada y enlazada con Google Cloud Firestore exitosamente'
        });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

// RECARGA MANUAL DESDE POSTGRESQL A DISCO EN CALIENTE
app.get('/api/erp/recargar-desde-postgres', async (req, res) => {
    try {
        if (dbERP && typeof dbERP.sincronizarTodoHaciaDisco === 'function') {
            await dbERP.sincronizarTodoHaciaDisco(__dirname);
            const unidades = getUnidades();
            broadcastSSE('units_updated', { units: unidades, autor: 'Recarga PostgreSQL', count: unidades.length });
            return res.json({ success: true, count: unidades.length, data: unidades });
        }
        res.status(503).json({ success: false, error: 'dbERP no disponible' });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.post('/api/cloud/sync-now', async (req, res) => {
    try {
        if (!cloudSync || !cloudSync.isCloudEnabled()) {
            return res.status(503).json({ success: false, message: 'CloudSync no habilitado (sin credenciales)' });
        }
        await cloudSync.syncAllFromCloudToDisk(__dirname);
        if (almacenAppModule && typeof almacenAppModule.reloadStore === 'function') {
            almacenAppModule.reloadStore();
        }
        res.json({ success: true, message: 'Sincronización completa con Google Cloud Firestore ejecutada con éxito' });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.listen(PORT, '0.0.0.0', () => {
    console.log('================================================================');
    console.log('       SISTEMA SMART WORKSHOP - SPA INTELIGENTE CESS');
    console.log('================================================================');
    console.log(`- En esta computadora:   http://localhost:${PORT}`);
    console.log(`- En tu celular / patio: http://${localIp}:${PORT}`);
    console.log('================================================================');
    iniciarTunelAutomatico();

    // Sincronizaciones automáticas iniciales ordenadas: PostgreSQL primero (fuente autoritativa) -> luego Firestore / Almacén
    (async () => {
        let pgSynced = false;
        if (dbERP && typeof dbERP.sincronizarTodoHaciaDisco === 'function') {
            try {
                pgSynced = await dbERP.sincronizarTodoHaciaDisco(__dirname);
                console.log('[ERP Sync] Datos descargados desde PostgreSQL a disco.');
                if (almacenAppModule && typeof almacenAppModule.reloadStore === 'function') {
                    almacenAppModule.reloadStore();
                    console.log('[ERP Sync] Almacén reloadStore ejecutado con éxito.');
                }
                if (almacenAppModule && typeof almacenAppModule.syncFromDatabase === 'function') {
                    await almacenAppModule.syncFromDatabase();
                    console.log('[ERP Sync] Almacén sincronizado con PostgreSQL con éxito.');
                }
            } catch (err) {
                console.error('[ERP Sync] Error en sincronización inicial hacia disco:', err.message);
            }
        }

        if (cloudSync && typeof cloudSync.syncAllFromCloudToDisk === 'function') {
            try {
                await cloudSync.syncAllFromCloudToDisk(__dirname, { skipTallerUnits: pgSynced });
                console.log(' [CloudSync] Arranque sincronizado con Google Cloud Firestore.');
                if (pgSynced) {
                    const cleanUnits = getUnidades();
                    const cleanArch = getUnidadesArchivadas();
                    if (typeof cloudSync.pushTallerData === 'function') cloudSync.pushTallerData(cleanUnits).catch(() => {});
                    if (typeof cloudSync.pushTallerArchivadas === 'function') cloudSync.pushTallerArchivadas(cleanArch).catch(() => {});
                }
                if (!pgSynced && almacenAppModule && typeof almacenAppModule.reloadStore === 'function') {
                    almacenAppModule.reloadStore();
                } else if (pgSynced && almacenAppModule && typeof almacenAppModule.syncFromDatabase === 'function') {
                    await almacenAppModule.syncFromDatabase();
                }
            } catch (err) {
                console.error(' [CloudSync] Error en sincronización inicial:', err.message);
            }
        }

        try { sincronizarFoliosConAlmacen('Inicio Servidor'); } catch(e) {}
        try {
            if (dbERP && typeof dbERP.obtenerPreventivosSnapshot === 'function') {
                const pgPrevs = await dbERP.obtenerPreventivosSnapshot();
                if (Array.isArray(pgPrevs) && pgPrevs.length > 0) {
                    persistirPreventivosCacheGlobal(pgPrevs, null, 'PostgreSQL Persisted Snapshot');
                }
            }
        } catch(e) {}
        try { sincronizarPreventivosConFirestore(false); } catch(e) {}
    })();

    // Respaldo periódico conservador (cada 10 minutos) para proteger la cuota gratuita de Firebase Spark (50k/día)
    // Los cambios inmediatos entran en vivo vía Firebase SDK del cliente (/api/preventivos/sync-snapshot) y SSE.
    setInterval(() => {
        try { sincronizarPreventivosConFirestore(false); } catch(e) {}
    }, 10 * 60 * 1000);
});
