const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

// =========================================================================
// MÓDULO DE PERSISTENCIA EMPRESARIAL (ERP) - ADAPTADOR POSTGRESQL & DUAL-STORAGE
// Cubre: Taller, Cajas y Remolques, Almacén y Sistema de Diésel & Rendimientos
// =========================================================================

let pool = null;
let isPostgresAvailable = false;
let isInitialized = false;

// Configuración de conexión (compatible con Render DATABASE_URL y variables estándar)
const connectionString = process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING || null;

if (connectionString) {
    try {
        const isLocalhost = connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
        pool = new Pool({
            connectionString: connectionString,
            ssl: isLocalhost ? false : { rejectUnauthorized: false },
            max: 10,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000
        });

        pool.on('error', (err) => {
            console.error('[PostgreSQL Error en Pool]:', err.message);
        });

        isPostgresAvailable = true;
        console.log('[PostgreSQL] Conexión configurada con base de datos remota.');
    } catch (e) {
        console.warn('[PostgreSQL] Error al configurar Pool:', e.message);
        isPostgresAvailable = false;
    }
} else {
    console.log('[PostgreSQL] DATABASE_URL no detectada en variables de entorno.');
    console.log('[PostgreSQL] Operando en modo Híbrido: Archivos Locales + Memoria Transaccional con Respaldo Automático.');
}

// -------------------------------------------------------------------------
// 1. INICIALIZACIÓN DE ESQUEMA RELACIONAL (DDL SEGURO)
// -------------------------------------------------------------------------
async function inicializarEsquemaPostgres() {
    if (!isPostgresAvailable || !pool) return false;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // A) MÓDULO TALLER Y FLOTA
        await client.query(`
            CREATE TABLE IF NOT EXISTS taller_unidades (
                id VARCHAR(64) PRIMARY KEY,
                sucursal VARCHAR(64) DEFAULT 'Apodaca',
                estado VARCHAR(64) DEFAULT 'proceso',
                defecto TEXT,
                reporte TEXT,
                notas TEXT,
                costo NUMERIC DEFAULT 0,
                costo_refacciones NUMERIC DEFAULT 0,
                costo_preventivo NUMERIC DEFAULT 0,
                costo_correctivo NUMERIC DEFAULT 0,
                tipo_procedimiento VARCHAR(64) DEFAULT 'correctivo',
                folio_almacen VARCHAR(64),
                fecha_ingreso VARCHAR(64),
                fecha_listo VARCHAR(64),
                fecha_salida VARCHAR(64),
                hora_salida VARCHAR(32),
                motivo_salida TEXT,
                notas_salida TEXT,
                km_salida NUMERIC,
                archivada BOOLEAN DEFAULT false,
                avances JSONB DEFAULT '[]'::jsonb,
                piezas JSONB DEFAULT '[]'::jsonb,
                historial JSONB DEFAULT '[]'::jsonb,
                datos_extra JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS fecha_listo VARCHAR(64);
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS fecha_salida VARCHAR(64);
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS hora_salida VARCHAR(32);
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS motivo_salida TEXT;
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS notas_salida TEXT;
            ALTER TABLE taller_unidades ADD COLUMN IF NOT EXISTS km_salida NUMERIC;

            CREATE TABLE IF NOT EXISTS taller_unidades_archivadas (
                id VARCHAR(64) PRIMARY KEY,
                sucursal VARCHAR(64),
                estado VARCHAR(64),
                defecto TEXT,
                reporte TEXT,
                notas TEXT,
                costo NUMERIC DEFAULT 0,
                costo_refacciones NUMERIC DEFAULT 0,
                costo_preventivo NUMERIC DEFAULT 0,
                costo_correctivo NUMERIC DEFAULT 0,
                tipo_procedimiento VARCHAR(64) DEFAULT 'correctivo',
                folio_almacen VARCHAR(64),
                fecha_ingreso VARCHAR(64),
                fecha_listo VARCHAR(64),
                fecha_salida VARCHAR(64),
                hora_salida VARCHAR(32),
                folio_orden VARCHAR(64),
                motivo_salida TEXT,
                notas_salida TEXT,
                km_salida NUMERIC,
                avances JSONB DEFAULT '[]'::jsonb,
                piezas JSONB DEFAULT '[]'::jsonb,
                historial JSONB DEFAULT '[]'::jsonb,
                datos_extra JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS costo_preventivo NUMERIC DEFAULT 0;
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS costo_correctivo NUMERIC DEFAULT 0;
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS tipo_procedimiento VARCHAR(64) DEFAULT 'correctivo';
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS fecha_listo VARCHAR(64);
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS hora_salida VARCHAR(32);
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS notas_salida TEXT;
            ALTER TABLE taller_unidades_archivadas ADD COLUMN IF NOT EXISTS km_salida NUMERIC;

            CREATE TABLE IF NOT EXISTS taller_remolques (
                id VARCHAR(64) PRIMARY KEY,
                tipo VARCHAR(64) DEFAULT 'Caja Seca 53',
                marca VARCHAR(64),
                anio VARCHAR(16),
                placas VARCHAR(32),
                estado VARCHAR(64) DEFAULT 'proceso',
                sistema VARCHAR(64) DEFAULT 'General',
                defecto TEXT,
                reporte TEXT,
                mecanico VARCHAR(128) DEFAULT 'Sin asignar',
                costo NUMERIC DEFAULT 0,
                costo_refacciones NUMERIC DEFAULT 0,
                sucursal VARCHAR(64) DEFAULT 'Apodaca',
                folio_almacen VARCHAR(64),
                fecha VARCHAR(64),
                fecha_ingreso VARCHAR(64),
                fecha_listo VARCHAR(64),
                piezas JSONB DEFAULT '[]'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            ALTER TABLE taller_remolques ADD COLUMN IF NOT EXISTS fecha_listo VARCHAR(64);

            CREATE TABLE IF NOT EXISTS taller_rescates (
                id VARCHAR(64) PRIMARY KEY,
                folio VARCHAR(64),
                unidad VARCHAR(64),
                operador VARCHAR(128),
                telefono VARCHAR(64),
                carretera TEXT,
                kilometro VARCHAR(64),
                km VARCHAR(64),
                tramo TEXT,
                sentido VARCHAR(64),
                falla_reportada TEXT,
                tipo_falla VARCHAR(64),
                costo_estimado NUMERIC DEFAULT 0,
                costo_real NUMERIC DEFAULT 0,
                estado VARCHAR(64) DEFAULT 'EN_CAMINO',
                estatus VARCHAR(64) DEFAULT 'EN_CAMINO',
                mecanico_asignado VARCHAR(128),
                proveedor_externo VARCHAR(128),
                tiempo_llegada VARCHAR(64),
                tiempo_resolucion VARCHAR(64),
                hora_conclusion VARCHAR(64),
                notas TEXT,
                sucursal VARCHAR(64) DEFAULT 'Apodaca',
                fecha VARCHAR(64),
                hora_reporte VARCHAR(64),
                avances JSONB DEFAULT '[]'::jsonb,
                raw_data JSONB,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            ALTER TABLE taller_rescates ADD COLUMN IF NOT EXISTS raw_data JSONB;

            CREATE TABLE IF NOT EXISTS taller_preventivos (
                unidad VARCHAR(64) PRIMARY KEY,
                division VARCHAR(64) DEFAULT 'RL',
                marca VARCHAR(64),
                tracto VARCHAR(64),
                km_actual NUMERIC DEFAULT 0,
                km_ant NUMERIC DEFAULT 0,
                fecha_realizado VARCHAR(64),
                proximo_mtto NUMERIC DEFAULT 0,
                km_restantes NUMERIC DEFAULT 0,
                estatus VARCHAR(64) DEFAULT 'VIGENTE',
                ubicacion TEXT,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS taller_bitacoras (
                id VARCHAR(64) PRIMARY KEY,
                fecha VARCHAR(32),
                hora VARCHAR(32),
                titulo TEXT,
                responsable VARCHAR(128),
                resumen JSONB DEFAULT '{}'::jsonb,
                notas_cierre TEXT,
                movimientos JSONB DEFAULT '[]'::jsonb,
                unidades JSONB DEFAULT '[]'::jsonb,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS taller_gastos_semanales (
                id VARCHAR(64) PRIMARY KEY,
                categoria VARCHAR(32) NOT NULL DEFAULT 'CORRECTIVO',
                ref VARCHAR(32),
                mes VARCHAR(32),
                semana_num INTEGER DEFAULT 0,
                semana_rango VARCHAR(64),
                folio VARCHAR(64),
                fecha VARCHAR(32),
                economico VARCHAR(64),
                operador VARCHAR(128),
                tipo_servicio VARCHAR(64),
                status VARCHAR(32) DEFAULT 'listo',
                fecha_compromiso VARCHAR(32),
                responsable VARCHAR(128),
                ubicacion VARCHAR(128),
                proveedores JSONB DEFAULT '[]'::jsonb,
                piezas TEXT,
                cantidad NUMERIC DEFAULT 1,
                total NUMERIC DEFAULT 0,
                diagnostico TEXT,
                comentarios TEXT,
                origen VARCHAR(32) DEFAULT 'manual',
                raw_data JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS taller_usuarios (
                id VARCHAR(64) PRIMARY KEY,
                nombre VARCHAR(128),
                rol VARCHAR(64),
                pin VARCHAR(32),
                permisos JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // B) MÓDULO DE DIÉSEL Y RENDIMIENTOS (100% PROTEGIDO E INTEGRADO)
        await client.query(`
            CREATE TABLE IF NOT EXISTS diesel_registros_rendimiento (
                id VARCHAR(64) PRIMARY KEY,
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                fecha VARCHAR(64),
                unidad VARCHAR(64),
                operador VARCHAR(128),
                ruta VARCHAR(64),
                km_recorridos NUMERIC DEFAULT 0,
                km_total NUMERIC DEFAULT 0,
                rend_ecm NUMERIC DEFAULT 0,
                rend_fisico NUMERIC DEFAULT 0,
                ecm NUMERIC DEFAULT 0,
                real_total NUMERIC DEFAULT 0,
                real_apodaca NUMERIC DEFAULT 0,
                real_laredo NUMERIC DEFAULT 0,
                real_foraneo NUMERIC DEFAULT 0,
                urea NUMERIC DEFAULT 0,
                rend_urea NUMERIC DEFAULT 0,
                litros_ralenti NUMERIC DEFAULT 0,
                costo_diesel NUMERIC DEFAULT 0,
                costo_urea NUMERIC DEFAULT 0,
                costo_ralenti NUMERIC DEFAULT 0,
                bono NUMERIC DEFAULT 0,
                diferencia NUMERIC DEFAULT 0,
                carga_manejo NUMERIC DEFAULT 0,
                sellos TEXT,
                comentarios_sellos TEXT,
                dialogo TEXT,
                auxiliar VARCHAR(128),
                raw_data JSONB DEFAULT '{}'::jsonb,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_diesel_unidad ON diesel_registros_rendimiento(unidad);
            CREATE INDEX IF NOT EXISTS idx_diesel_operador ON diesel_registros_rendimiento(operador);

            CREATE TABLE IF NOT EXISTS diesel_operadores (
                id VARCHAR(64) PRIMARY KEY,
                nombre VARCHAR(128),
                numero_empleado VARCHAR(64),
                activo BOOLEAN DEFAULT true,
                ruta_habitual VARCHAR(64),
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS diesel_autorizaciones (
                id VARCHAR(64) PRIMARY KEY,
                fecha VARCHAR(64),
                unidad VARCHAR(64),
                operador VARCHAR(128),
                litros_autorizados NUMERIC DEFAULT 0,
                km_actual NUMERIC DEFAULT 0,
                destino TEXT,
                estatus VARCHAR(64) DEFAULT 'AUTORIZADO',
                autorizador VARCHAR(128),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS diesel_pipas (
                id VARCHAR(64) PRIMARY KEY,
                fecha VARCHAR(64),
                litros_recibidos NUMERIC DEFAULT 0,
                proveedor VARCHAR(128),
                factura VARCHAR(64),
                costo_total NUMERIC DEFAULT 0,
                notas TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS diesel_config (
                clave VARCHAR(64) PRIMARY KEY,
                valor JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // C) MÓDULO ALMACÉN E INVENTARIO
        await client.query(`
            CREATE TABLE IF NOT EXISTS almacen_catalog (
                id_pieza VARCHAR(64) PRIMARY KEY,
                numero_parte VARCHAR(64),
                descripcion TEXT,
                marca VARCHAR(64),
                stock_actual NUMERIC DEFAULT 0,
                stock_minimo NUMERIC DEFAULT 0,
                rack VARCHAR(32),
                nivel VARCHAR(32),
                precio_unitario NUMERIC DEFAULT 0,
                almacen VARCHAR(64) DEFAULT 'Almacén de Refacciones',
                almacen_id VARCHAR(64) DEFAULT 'refacciones',
                unidad_medida VARCHAR(32) DEFAULT 'PZ',
                datos_extra JSONB DEFAULT '{}'::jsonb,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_almacen_numpat ON almacen_catalog(numero_parte);

            CREATE TABLE IF NOT EXISTS almacen_movimientos (
                id VARCHAR(64) PRIMARY KEY,
                tipo VARCHAR(16) DEFAULT 'S',
                folio VARCHAR(64),
                fecha VARCHAR(32),
                hora VARCHAR(32),
                id_pieza VARCHAR(64),
                numero_parte VARCHAR(64),
                descripcion TEXT,
                marca VARCHAR(64),
                cantidad NUMERIC DEFAULT 1,
                unidad_camion VARCHAR(64),
                solicitante VARCHAR(128),
                precio_unitario NUMERIC DEFAULT 0,
                costo_total NUMERIC DEFAULT 0,
                factura VARCHAR(64),
                proveedor VARCHAR(128),
                ubicacion TEXT,
                motivo TEXT,
                anulado BOOLEAN DEFAULT false,
                datos_extra JSONB DEFAULT '{}'::jsonb,
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_almacen_mov_folio ON almacen_movimientos(folio);
            CREATE INDEX IF NOT EXISTS idx_almacen_mov_unidad ON almacen_movimientos(unidad_camion);

            CREATE TABLE IF NOT EXISTS almacen_folios_taller (
                folio VARCHAR(64) PRIMARY KEY,
                unidad VARCHAR(64),
                solicitante VARCHAR(128),
                motivo TEXT,
                fecha VARCHAR(32),
                hora VARCHAR(32),
                estado VARCHAR(64) DEFAULT 'abierto',
                timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            ALTER TABLE almacen_catalog
                ALTER COLUMN numero_parte TYPE TEXT,
                ALTER COLUMN marca TYPE TEXT,
                ALTER COLUMN rack TYPE TEXT,
                ALTER COLUMN nivel TYPE TEXT,
                ALTER COLUMN almacen TYPE TEXT,
                ALTER COLUMN almacen_id TYPE TEXT,
                ALTER COLUMN unidad_medida TYPE TEXT;

            ALTER TABLE almacen_movimientos
                ALTER COLUMN folio TYPE TEXT,
                ALTER COLUMN numero_parte TYPE TEXT,
                ALTER COLUMN marca TYPE TEXT,
                ALTER COLUMN factura TYPE TEXT,
                ALTER COLUMN proveedor TYPE TEXT,
                ALTER COLUMN solicitante TYPE TEXT,
                ALTER COLUMN unidad_camion TYPE TEXT;

            CREATE TABLE IF NOT EXISTS archivos_uploads (
                filename TEXT PRIMARY KEY,
                mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
                data_base64 TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        await client.query('COMMIT');
        console.log('[PostgreSQL] Esquema ERP verificado e inicializado correctamente.');
        return true;
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('[PostgreSQL] Error inicializando esquema:', err.message);
        return false;
    } finally {
        client.release();
    }
}

// -------------------------------------------------------------------------
// 2. MIGRACIÓN AUTOMÁTICA DESDE ARCHIVOS EXISTENTES A POSTGRESQL (SEMBRADO SEGURO)
// -------------------------------------------------------------------------
async function sembrarDatosInicialesSiVacio(rootDir = __dirname) {
    if (!isPostgresAvailable || !pool) return;

    try {
        const client = await pool.connect();
        try {
            // A) Sembrado de Taller Unidades
            const resUnidades = await client.query('SELECT COUNT(*) FROM taller_unidades;');
            if (parseInt(resUnidades.rows[0].count) === 0) {
                const fPath = path.join(rootDir, 'taller_db.json');
                if (fs.existsSync(fPath)) {
                    const unidades = JSON.parse(fs.readFileSync(fPath, 'utf8'));
                    if (Array.isArray(unidades) && unidades.length > 0) {
                        for (const u of unidades) {
                            await client.query(`
                                INSERT INTO taller_unidades 
                                (id, sucursal, estado, defecto, reporte, notas, costo, costo_refacciones, costo_preventivo, costo_correctivo, tipo_procedimiento, folio_almacen, fecha_ingreso, archivada, avances, piezas, historial)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
                                ON CONFLICT (id) DO NOTHING;
                            `, [
                                String(u.id), u.sucursal || 'Apodaca', u.estado || 'proceso', u.defecto || '', u.reporte || '', u.notas || '',
                                Number(u.costo) || 0, Number(u.costo_refacciones) || 0, Number(u.costo_preventivo) || 0, Number(u.costo_correctivo) || 0,
                                u.tipo_procedimiento || 'correctivo', u.folio_almacen || null, u.fecha_ingreso || null, Boolean(u.archivada),
                                JSON.stringify(u.avances || []), JSON.stringify(u.piezas || []), JSON.stringify(u.historial || [])
                            ]);
                        }
                        console.log(`[PostgreSQL Migración] Se migraron ${unidades.length} unidades activas de Taller.`);
                    }
                }
            }

            // B) Sembrado de Cajas y Remolques
            const resRem = await client.query('SELECT COUNT(*) FROM taller_remolques;');
            if (parseInt(resRem.rows[0].count) === 0) {
                const fPath = path.join(rootDir, 'taller_remolques.json');
                if (fs.existsSync(fPath)) {
                    const remolques = JSON.parse(fs.readFileSync(fPath, 'utf8'));
                    if (Array.isArray(remolques) && remolques.length > 0) {
                        for (const r of remolques) {
                            await client.query(`
                                INSERT INTO taller_remolques 
                                (id, tipo, marca, anio, placas, estado, sistema, defecto, reporte, mecanico, costo, costo_refacciones, sucursal, folio_almacen, fecha, fecha_ingreso, piezas)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
                                ON CONFLICT (id) DO NOTHING;
                            `, [
                                String(r.id), r.tipo || 'Caja Seca 53', r.marca || '', r.anio || '', r.placas || '', r.estado || 'proceso',
                                r.sistema || 'General', r.defecto || '', r.reporte || '', r.mecanico || 'Sin asignar',
                                Number(r.costo) || 0, Number(r.costo_refacciones) || 0, r.sucursal || 'Apodaca', r.folio_almacen || null,
                                r.fecha || null, r.fechaIngreso || null, JSON.stringify(r.piezas || [])
                            ]);
                        }
                        console.log(`[PostgreSQL Migración] Se migraron ${remolques.length} cajas y remolques reales.`);
                    }
                }
            }

            // C) Sembrado de Sistema de Diésel & Rendimientos
            const resDiesel = await client.query('SELECT COUNT(*) FROM diesel_registros_rendimiento;');
            if (parseInt(resDiesel.rows[0].count) === 0) {
                const fPath = path.join(rootDir, 'diesel_local_cache.json');
                if (fs.existsSync(fPath)) {
                    const dieselCache = JSON.parse(fs.readFileSync(fPath, 'utf8'));
                    const rendimientos = dieselCache.registros_rendimiento || [];
                    if (Array.isArray(rendimientos) && rendimientos.length > 0) {
                        for (const r of rendimientos) {
                            const numId = String(r.id || `d_${Date.now()}_${Math.random()}`);
                            const numCostoDiesel = typeof r.costo_diesel === 'string' ? Number(r.costo_diesel.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_diesel) || 0;
                            const numBono = typeof r.bono === 'string' ? Number(r.bono.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.bono) || 0;
                            const numCostoRalenti = typeof r.costo_ralenti === 'string' ? Number(r.costo_ralenti.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_ralenti) || 0;

                            await client.query(`
                                INSERT INTO diesel_registros_rendimiento 
                                (id, fecha, unidad, operador, ruta, km_recorridos, km_total, rend_ecm, rend_fisico, ecm, real_total, real_apodaca, real_laredo, real_foraneo, urea, rend_urea, litros_ralenti, costo_diesel, costo_ralenti, bono, diferencia, carga_manejo, sellos, comentarios_sellos, dialogo, auxiliar, raw_data)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
                                ON CONFLICT (id) DO NOTHING;
                            `, [
                                numId, r.fecha || '', String(r.unidad || ''), r.operador || '', r.ruta || '',
                                Number(r.km_recorridos) || 0, Number(r.km_total) || 0, Number(r.rend_ecm) || 0, Number(r.rend_fisico) || 0,
                                Number(r.ecm) || 0, Number(r.real_total) || 0, Number(r.real_apodaca) || 0, Number(r.real_laredo) || 0, Number(r.real_foraneo) || 0,
                                Number(r.urea) || 0, Number(r.rend_urea) || 0, Number(r.litros_ralenti) || 0, numCostoDiesel, numCostoRalenti, numBono,
                                Number(r.diferencia) || 0, Number(r.carga_manejo) || 0, r.sellos || '', r.comentarios_sellos || '', r.dialogo || '', r.auxiliar || '',
                                JSON.stringify(r)
                            ]);
                        }
                        console.log(`[PostgreSQL Migración] Se migraron ${rendimientos.length} registros históricos de Diésel y Rendimientos.`);
                    }

                    // Operadores
                    const operadores = dieselCache.operadores || [];
                    for (const op of operadores) {
                        const opId = String(op.id || op.nombre || Math.random());
                        await client.query(`
                            INSERT INTO diesel_operadores (id, nombre, numero_empleado, activo)
                            VALUES ($1, $2, $3, $4)
                            ON CONFLICT (id) DO NOTHING;
                        `, [opId, op.nombre || opId, op.numero_empleado || '', true]);
                    }

                    // Autorizaciones de Diesel
                    const auts = dieselCache.autorizaciones || [];
                    for (const a of auts) {
                        await client.query(`
                            INSERT INTO diesel_autorizaciones (id, fecha, unidad, operador, litros_autorizados, km_actual, destino, estatus, autorizador)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                            ON CONFLICT (id) DO NOTHING;
                        `, [
                            String(a.id || Math.random()), a.fecha || '', String(a.unidad || ''), a.operador || '',
                            Number(a.litros_autorizados) || 0, Number(a.km_actual) || 0, a.destino || '', a.estatus || 'AUTORIZADO', a.autorizador || ''
                        ]);
                    }
                }
            }

            // D) Sembrado de Almacén
            const resAlm = await client.query('SELECT COUNT(*) FROM almacen_movimientos;');
            if (parseInt(resAlm.rows[0].count) === 0) {
                const fPath = path.join(rootDir, 'almacen_datos.json');
                if (fs.existsSync(fPath)) {
                    const almData = JSON.parse(fs.readFileSync(fPath, 'utf8'));
                    const catalog = almData.catalog || {};
                    for (const [idPieza, item] of Object.entries(catalog)) {
                        await client.query(`
                            INSERT INTO almacen_catalog (id_pieza, numero_parte, descripcion, marca, stock_actual, stock_minimo, rack, nivel, precio_unitario, almacen, almacen_id, unidad_medida)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                            ON CONFLICT (id_pieza) DO NOTHING;
                        `, [
                            idPieza, item.numero_parte || '', item.descripcion || '', item.marca || '',
                            Number(item.stock_actual) || 0, Number(item.stock_minimo) || 0, item.rack || '', item.nivel || '',
                            Number(item.precio_unitario) || 0, item.almacen || 'Almacén de Refacciones', item.almacen_id || 'refacciones', item.unidad || 'PZ'
                        ]);
                    }

                    const movs = almData.movimientos || almData.salidas || [];
                    for (const m of movs) {
                        const pu = Number(m.costo_unitario || m.precio_unitario) || 0;
                        const tot = Number(m.costo_total !== undefined ? m.costo_total : (m.total_costo || (m.cantidad * pu))) || 0;
                        await client.query(`
                            INSERT INTO almacen_movimientos 
                            (id, tipo, folio, fecha, hora, id_pieza, numero_parte, descripcion, marca, cantidad, unidad_camion, solicitante, precio_unitario, costo_total, factura, proveedor, ubicacion, motivo, anulado)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
                            ON CONFLICT (id) DO NOTHING;
                        `, [
                            String(m.id), m.tipo || 'S', m.folio || '', m.fecha || '', m.hora || '',
                            m.id_pieza || '', m.numero_parte || '', m.descripcion || '', m.marca || '',
                            Number(m.cantidad) || 1, String(m.unidad_camion || m.unidad || ''), m.solicitante || '',
                            pu, tot, m.factura || '', m.proveedor || '', m.ubicacion || '', m.motivo || '', Boolean(m.anulado)
                        ]);
                    }
                    console.log(`[PostgreSQL Migración] Se migraron ${Object.keys(catalog).length} productos y ${movs.length} movimientos de Almacén.`);
                }
            }

            // E) Sembrado de Rescates Carreteros
            const resResc = await client.query('SELECT COUNT(*) FROM taller_rescates;');
            if (parseInt(resResc.rows[0].count) === 0) {
                const fPath = path.join(rootDir, 'taller_rescates.json');
                if (fs.existsSync(fPath)) {
                    const rescates = JSON.parse(fs.readFileSync(fPath, 'utf8'));
                    if (Array.isArray(rescates) && rescates.length > 0) {
                        for (const r of rescates) {
                            if (String(r.unidad).trim() === '75') continue; // Ignorar prueba de unidad 75
                            await client.query(`
                                INSERT INTO taller_rescates 
                                (id, folio, unidad, operador, telefono, carretera, kilometro, km, tramo, sentido, falla_reportada, tipo_falla, costo_estimado, costo_real, estado, estatus, mecanico_asignado, proveedor_externo, tiempo_llegada, tiempo_resolucion, hora_conclusion, notas, sucursal, fecha, hora_reporte, avances, raw_data)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
                                ON CONFLICT (id) DO NOTHING;
                            `, [
                                String(r.id), r.folio || '', String(r.unidad || ''), r.operador || '', r.telefono_operador || r.telefono || '',
                                r.carretera || '', r.kilometro || '', r.km || '', r.tramo || '', r.sentido || '',
                                r.falla_reportada || r.falla || '', r.tipo_falla || 'Mecánica', Number(r.costo_estimado || r.costo) || 0,
                                Number(r.costo_real) || 0, r.estado || 'EN_CAMINO', r.estatus || r.estado || 'EN_CAMINO',
                                r.mecanico_asignado || r.mecanico || '', r.proveedor_externo || '', r.tiempo_llegada || '',
                                r.tiempo_resolucion || '', r.hora_conclusion || null, r.notas || '', r.sucursal || 'Apodaca',
                                r.fecha || '', r.hora_reporte || '', JSON.stringify(r.avances || []), JSON.stringify(r)
                            ]);
                        }
                        console.log(`[PostgreSQL Migración] Se migraron ${rescates.length} rescates carreteros.`);
                    }
                }
            }

            // F) Sembrado de archivos físicos de uploads/ hacia PostgreSQL (persistencia ante reinicios en la nube)
            try {
                const upDir = path.join(rootDir, 'uploads');
                if (fs.existsSync(upDir)) {
                    const upFiles = fs.readdirSync(upDir).filter(f => /\.(jpg|jpeg|png|webp|gif)$/i.test(f));
                    let seededCount = 0;
                    for (const fname of upFiles) {
                        try {
                            const fpath = path.join(upDir, fname);
                            const stat = fs.statSync(fpath);
                            if (!stat.isFile() || stat.size === 0 || stat.size > 10 * 1024 * 1024) continue;
                            const ext = path.extname(fname).toLowerCase();
                            const mime = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : (ext === '.gif' ? 'image/gif' : 'image/jpeg'));
                            const b64 = fs.readFileSync(fpath).toString('base64');
                            const ins = await client.query(`
                                INSERT INTO archivos_uploads (filename, mime_type, data_base64)
                                VALUES ($1, $2, $3)
                                ON CONFLICT (filename) DO NOTHING;
                            `, [fname, mime, b64]);
                            if (ins.rowCount > 0) seededCount++;
                        } catch (_) {}
                    }
                    if (seededCount > 0) {
                        console.log(`[PostgreSQL Migración] Se respaldaron ${seededCount} fotografías de /uploads/ en PostgreSQL.`);
                    }
                }
            } catch (eUp) {
                console.warn('[PostgreSQL Migración Uploads]:', eUp.message);
            }

            // G) Sembrado de Reporte Histórico de Gastos Semanales (Julio - Noviembre 2026)
            try {
                const resGastos = await client.query('SELECT COUNT(*) FROM taller_gastos_semanales;');
                if (parseInt(resGastos.rows[0].count) === 0) {
                    const fHist = path.join(rootDir, 'taller_gastos_historico_2026.json');
                    if (fs.existsSync(fHist)) {
                        const histJson = JSON.parse(fs.readFileSync(fHist, 'utf8'));
                        const regs = Array.isArray(histJson.registros) ? histJson.registros : [];
                        for (const g of regs) {
                            await client.query(`
                                INSERT INTO taller_gastos_semanales
                                (id, categoria, ref, mes, semana_num, semana_rango, folio, fecha, economico, operador, tipo_servicio, status, fecha_compromiso, responsable, ubicacion, proveedores, piezas, cantidad, total, diagnostico, comentarios, origen, raw_data)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23)
                                ON CONFLICT (id) DO NOTHING;
                            `, [
                                String(g.id),
                                g.categoria || 'CORRECTIVO',
                                g.ref || '',
                                g.mes || '',
                                Number(g.semana_num) || 0,
                                g.semana_rango || '',
                                g.folio || '',
                                g.fecha || '',
                                String(g.economico || ''),
                                g.operador || '',
                                g.tipo_servicio || '',
                                g.status || 'listo',
                                g.fecha_compromiso || '',
                                g.responsable || '',
                                g.ubicacion || '',
                                JSON.stringify(g.proveedores || []),
                                String(g.piezas || ''),
                                Number(g.cantidad) || 1,
                                Number(g.total) || 0,
                                g.diagnostico || '',
                                g.comentarios || '',
                                g.origen || 'excel_historico',
                                JSON.stringify(g)
                            ]);
                        }
                        console.log(`[PostgreSQL Migración] Se migraron ${regs.length} registros históricos de gastos semanales (Jul-Nov 2026).`);
                    }
                }
            } catch (eGastos) {
                console.warn('[PostgreSQL Migración Gastos Semanales]:', eGastos.message);
            }

        } finally {
            client.release();
        }
    } catch (err) {
        console.error('[PostgreSQL Migración Error]:', err.message);
    }
}

async function guardarArchivoUpload(filename, mimeType, buffer) {
    if (!filename || !buffer) return false;
    const safeName = path.basename(String(filename));
    if (!isPostgresAvailable || !pool) return false;
    try {
        const b64 = Buffer.isBuffer(buffer) ? buffer.toString('base64') : Buffer.from(buffer).toString('base64');
        await pool.query(`
            INSERT INTO archivos_uploads (filename, mime_type, data_base64, created_at)
            VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
            ON CONFLICT (filename) DO UPDATE SET
                mime_type = EXCLUDED.mime_type,
                data_base64 = EXCLUDED.data_base64,
                created_at = CURRENT_TIMESTAMP;
        `, [safeName, mimeType || 'image/jpeg', b64]);
        return true;
    } catch (e) {
        console.error('[PostgreSQL guardarArchivoUpload Error]:', e.message);
        return false;
    }
}

async function obtenerArchivoUpload(filename) {
    if (!filename || !isPostgresAvailable || !pool) return null;
    try {
        const safeName = path.basename(String(filename));
        const res = await pool.query('SELECT mime_type, data_base64 FROM archivos_uploads WHERE filename = $1 LIMIT 1;', [safeName]);
        if (res.rows.length > 0 && res.rows[0].data_base64) {
            return {
                mimeType: res.rows[0].mime_type || 'image/jpeg',
                buffer: Buffer.from(res.rows[0].data_base64, 'base64')
            };
        }
    } catch (e) {
        console.error('[PostgreSQL obtenerArchivoUpload Error]:', e.message);
    }
    return null;
}

// -------------------------------------------------------------------------
// 3. CAPA DE ACCESO DUAL-STORAGE (POSTGRESQL + LOCAL BACKUP REFLEJO)
// -------------------------------------------------------------------------

// TALLER UNIDADES
async function obtenerUnidadesTaller() {
    if (isPostgresAvailable && pool) {
        try {
            await pool.query("DELETE FROM taller_unidades WHERE LOWER(id) = 'deteccion';");
            await pool.query("UPDATE taller_unidades SET piezas = '[]'::jsonb, costo = 0, costo_refacciones = 0, costo_preventivo = 0, costo_correctivo = 0 WHERE estado = 'considerar' AND archivada = false AND (folio_almacen IS NULL OR folio_almacen = '');");
            const res = await pool.query('SELECT * FROM taller_unidades WHERE archivada = false ORDER BY id ASC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    sucursal: r.sucursal,
                    estado: r.estado,
                    defecto: r.defecto,
                    reporte: r.reporte,
                    notas: r.notas,
                    costo: Number(r.costo) || 0,
                    costo_refacciones: Number(r.costo_refacciones) || 0,
                    costo_preventivo: Number(r.costo_preventivo) || 0,
                    costo_correctivo: Number(r.costo_correctivo) || 0,
                    tipo_procedimiento: r.tipo_procedimiento,
                    folio_almacen: r.folio_almacen,
                    fecha_ingreso: r.fecha_ingreso || null,
                    fecha_listo: r.fecha_listo || null,
                    categoriaFalla: (r.datos_extra && r.datos_extra.categoriaFalla) || undefined,
                    fechaRefaccion: (r.datos_extra && r.datos_extra.fechaRefaccion) || undefined,
                    estadoTimestamp: (r.datos_extra && r.datos_extra.estadoTimestamp) || undefined,
                    situacion_detectada: (r.datos_extra && r.datos_extra.situacion_detectada) || undefined,
                    refacciones_requeridas: (r.datos_extra && r.datos_extra.refacciones_requeridas) || undefined,
                    trabajos_requeridos: (r.datos_extra && r.datos_extra.trabajos_requeridos) || undefined,
                    prioridad: (r.datos_extra && r.datos_extra.prioridad) || undefined,
                    reportado_por: (r.datos_extra && r.datos_extra.reportado_por) || undefined,
                    proveedor_externo: (r.datos_extra && r.datos_extra.proveedor_externo) || undefined,
                    factura_externa: (r.datos_extra && r.datos_extra.factura_externa) || undefined,
                    costo_externo: (r.datos_extra && r.datos_extra.costo_externo !== undefined) ? Number(r.datos_extra.costo_externo) || 0 : undefined,
                    proveedores_detalle: (r.datos_extra && Array.isArray(r.datos_extra.proveedores_detalle)) ? r.datos_extra.proveedores_detalle : undefined,
                    operador: (r.datos_extra && r.datos_extra.operador) || undefined,
                    responsable: (r.datos_extra && r.datos_extra.responsable) || undefined,
                    archivada: r.archivada,
                    avances: r.avances || [],
                    piezas: r.piezas || [],
                    historial: r.historial || []
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Unidades Error, usando disco]:', e.message);
        }
    }
    // Fallback a disco
    try {
        const f = path.join(__dirname, 'taller_db.json');
        if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch(e) {}
    return [];
}

async function guardarUnidadesTaller(unidades) {
    if (!Array.isArray(unidades)) return false;
    const limpias = unidades.filter(u => u && u.id && String(u.id).trim().toLowerCase() !== 'deteccion');

    // Respaldo en disco local garantizado siempre (Zero Data Loss)
    try {
        const f = path.join(__dirname, 'taller_db.json');
        fs.writeFileSync(f, JSON.stringify(limpias, null, 2), 'utf8');
    } catch (e) {}

    if (isPostgresAvailable && pool) {
        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                await client.query("DELETE FROM taller_unidades WHERE LOWER(id) = 'deteccion';");
                for (const u of limpias) {
                    const extra = {
                        categoriaFalla: u.categoriaFalla || null,
                        fechaRefaccion: u.fechaRefaccion || null,
                        estadoTimestamp: u.estadoTimestamp || null,
                        situacion_detectada: u.situacion_detectada || null,
                        refacciones_requeridas: u.refacciones_requeridas || null,
                        trabajos_requeridos: u.trabajos_requeridos || null,
                        prioridad: u.prioridad || null,
                        reportado_por: u.reportado_por || null,
                        proveedor_externo: u.proveedor_externo || null,
                        factura_externa: u.factura_externa || null,
                        costo_externo: Number(u.costo_externo) || 0,
                        proveedores_detalle: Array.isArray(u.proveedores_detalle) ? u.proveedores_detalle : null,
                        operador: u.operador || null,
                        responsable: u.responsable || null,
                        reincorporada: Boolean(u.reincorporada)
                    };
                    await client.query(`
                        INSERT INTO taller_unidades 
                        (id, sucursal, estado, defecto, reporte, notas, costo, costo_refacciones, costo_preventivo, costo_correctivo, tipo_procedimiento, folio_almacen, fecha_ingreso, fecha_listo, archivada, avances, piezas, historial, datos_extra, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            sucursal = EXCLUDED.sucursal,
                            estado = CASE WHEN taller_unidades.archivada = true AND EXCLUDED.estado <> 'considerar' AND COALESCE((EXCLUDED.datos_extra->>'reincorporada')::boolean, false) = false THEN taller_unidades.estado ELSE EXCLUDED.estado END,
                            defecto = CASE WHEN taller_unidades.archivada = true AND EXCLUDED.estado <> 'considerar' AND COALESCE((EXCLUDED.datos_extra->>'reincorporada')::boolean, false) = false THEN taller_unidades.defecto ELSE EXCLUDED.defecto END,
                            reporte = CASE WHEN taller_unidades.archivada = true AND EXCLUDED.estado <> 'considerar' AND COALESCE((EXCLUDED.datos_extra->>'reincorporada')::boolean, false) = false THEN taller_unidades.reporte ELSE EXCLUDED.reporte END,
                            notas = EXCLUDED.notas,
                            costo = EXCLUDED.costo,
                            costo_refacciones = EXCLUDED.costo_refacciones,
                            costo_preventivo = EXCLUDED.costo_preventivo,
                            costo_correctivo = EXCLUDED.costo_correctivo,
                            tipo_procedimiento = EXCLUDED.tipo_procedimiento,
                            folio_almacen = EXCLUDED.folio_almacen,
                            fecha_ingreso = COALESCE(EXCLUDED.fecha_ingreso, taller_unidades.fecha_ingreso),
                            fecha_listo = EXCLUDED.fecha_listo,
                            archivada = CASE WHEN EXCLUDED.estado = 'considerar' OR COALESCE((EXCLUDED.datos_extra->>'reincorporada')::boolean, false) = true THEN false WHEN taller_unidades.archivada = true THEN true ELSE EXCLUDED.archivada END,
                            avances = EXCLUDED.avances,
                            piezas = EXCLUDED.piezas,
                            historial = EXCLUDED.historial,
                            datos_extra = EXCLUDED.datos_extra,
                            updated_at = CURRENT_TIMESTAMP;
                    `, [
                        String(u.id), u.sucursal || 'Apodaca', u.estado || 'proceso', u.defecto || '', u.reporte || '', u.notas || '',
                        Number(u.costo) || 0, Number(u.costo_refacciones) || 0, Number(u.costo_preventivo) || 0, Number(u.costo_correctivo) || 0,
                        u.tipo_procedimiento || 'correctivo', u.folio_almacen || null, u.fecha_ingreso || null, u.fecha_listo || null, Boolean(u.archivada),
                        JSON.stringify(u.avances || []), JSON.stringify(u.piezas || []), JSON.stringify(u.historial || []), JSON.stringify(extra)
                    ]);
                }
                // Actualización segura de unidades activas sin sobreescritura destructiva
                await client.query('COMMIT');
                return true;
            } catch (err) {
                await client.query('ROLLBACK');
                console.error('[PostgreSQL Save Unidades Error]:', err.message);
            } finally {
                client.release();
            }
        } catch(e) {}
    }
    return true;
}

// CAJAS Y REMOLQUES
async function obtenerRemolquesTaller() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_remolques WHERE archivado = false OR archivado IS NULL ORDER BY id ASC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    tipo: r.tipo,
                    marca: r.marca,
                    anio: r.anio,
                    placas: r.placas,
                    estado: r.estado,
                    sistema: r.sistema,
                    defecto: r.defecto,
                    reporte: r.reporte,
                    mecanico: r.mecanico,
                    costo: Number(r.costo) || 0,
                    costo_refacciones: Number(r.costo_refacciones) || 0,
                    sucursal: r.sucursal,
                    folio_almacen: r.folio_almacen,
                    fecha: r.fecha,
                    fechaIngreso: r.fecha_ingreso,
                    fecha_listo: r.fecha_listo || null,
                    piezas: r.piezas || []
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Remolques Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'taller_remolques.json');
        if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch(e) {}
    return [];
}

async function guardarRemolquesTaller(remolques) {
    if (!Array.isArray(remolques)) return false;

    try {
        const f = path.join(__dirname, 'taller_remolques.json');
        fs.writeFileSync(f, JSON.stringify(remolques, null, 2), 'utf8');
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                for (const r of remolques) {
                    await client.query(`
                        INSERT INTO taller_remolques 
                        (id, tipo, marca, anio, placas, estado, sistema, defecto, reporte, mecanico, costo, costo_refacciones, sucursal, folio_almacen, fecha, fecha_ingreso, fecha_listo, piezas, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            tipo = EXCLUDED.tipo,
                            marca = EXCLUDED.marca,
                            anio = EXCLUDED.anio,
                            placas = EXCLUDED.placas,
                            estado = EXCLUDED.estado,
                            sistema = EXCLUDED.sistema,
                            defecto = EXCLUDED.defecto,
                            reporte = EXCLUDED.reporte,
                            mecanico = EXCLUDED.mecanico,
                            costo = EXCLUDED.costo,
                            costo_refacciones = EXCLUDED.costo_refacciones,
                            sucursal = EXCLUDED.sucursal,
                            folio_almacen = EXCLUDED.folio_almacen,
                            fecha = EXCLUDED.fecha,
                            fecha_ingreso = COALESCE(EXCLUDED.fecha_ingreso, taller_remolques.fecha_ingreso),
                            fecha_listo = EXCLUDED.fecha_listo,
                            piezas = EXCLUDED.piezas,
                            updated_at = CURRENT_TIMESTAMP;
                    `, [
                        String(r.id), r.tipo || 'Caja Seca 53', r.marca || '', r.anio || '', r.placas || '', r.estado || 'proceso',
                        r.sistema || 'General', r.defecto || '', r.reporte || '', r.mecanico || 'Sin asignar',
                        Number(r.costo) || 0, Number(r.costo_refacciones) || 0, r.sucursal || 'Apodaca', r.folio_almacen || null,
                        r.fecha || null, r.fechaIngreso || null, r.fecha_listo || null, JSON.stringify(r.piezas || [])
                    ]);
                }
                const activeIds = remolques.map(r => String(r.id));
                if (activeIds.length > 0) {
                    await client.query(
                        'DELETE FROM taller_remolques WHERE (archivado = false OR archivado IS NULL) AND NOT (id = ANY($1));',
                        [activeIds]
                    );
                }
                await client.query('COMMIT');
                return true;
            } catch (err) {
                await client.query('ROLLBACK');
                console.error('[PostgreSQL Save Remolques Error]:', err.message);
            } finally {
                client.release();
            }
        } catch(e) {}
    }
    return true;
}

// =========================================================================
// MÓDULO RESCATES CARRETEROS (AUXILIOS EN RUTA)
// =========================================================================

async function obtenerRescatesTaller() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_rescates ORDER BY updated_at DESC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => {
                    const raw = (r.raw_data && typeof r.raw_data === 'object') ? r.raw_data : {};
                    return {
                        id: r.id,
                        folio: r.folio || raw.folio || `RC-${r.id}`,
                        unidad: r.unidad || raw.unidad || '',
                        operador: r.operador || raw.operador || '',
                        telefono_operador: r.telefono || raw.telefono_operador || '',
                        carretera: r.carretera || raw.carretera || '',
                        kilometro: r.kilometro || raw.kilometro || '',
                        km: r.km || raw.km || '',
                        tramo: r.tramo || raw.tramo || '',
                        sentido: r.sentido || raw.sentido || '',
                        falla_reportada: r.falla_reportada || raw.falla_reportada || r.falla || '',
                        tipo_falla: r.tipo_falla || raw.tipo_falla || 'Mecánica',
                        estado: r.estado || raw.estado || 'EN_CAMINO',
                        estatus: r.estatus || raw.estatus || r.estado || 'EN_CAMINO',
                        mecanico_asignado: r.mecanico_asignado || raw.mecanico_asignado || r.mecanico || '',
                        proveedor_externo: r.proveedor_externo || raw.proveedor_externo || '',
                        costo_estimado: Number(r.costo_estimado || raw.costo_estimado || r.costo) || 0,
                        costo_real: Number(r.costo_real || raw.costo_real) || 0,
                        tiempo_llegada: r.tiempo_llegada || raw.tiempo_llegada || '',
                        tiempo_resolucion: r.tiempo_resolucion || raw.tiempo_resolucion || '',
                        hora_conclusion: r.hora_conclusion || raw.hora_conclusion || null,
                        notas: r.notas || raw.notas || '',
                        sucursal: r.sucursal || raw.sucursal || 'Apodaca',
                        fecha: r.fecha || raw.fecha || '',
                        hora_reporte: r.hora_reporte || raw.hora_reporte || '',
                        avances: r.avances || raw.avances || []
                    };
                }).filter(r => String(r.unidad).trim() !== '75');
            }
        } catch (err) {
            console.error('[PostgreSQL Read Rescates Error]:', err.message);
        }
    }

    // Fallback archivo local
    try {
        const f = path.join(__dirname, 'taller_rescates.json');
        if (fs.existsSync(f)) {
            const data = JSON.parse(fs.readFileSync(f, 'utf8'));
            if (Array.isArray(data)) return data.filter(r => String(r.unidad).trim() !== '75');
        }
    } catch(e) {}
    return [];
}

async function guardarRescatesTaller(rescates) {
    if (!Array.isArray(rescates)) return false;
    const limpios = rescates.filter(r => String(r.unidad).trim() !== '75');

    try {
        const f = path.join(__dirname, 'taller_rescates.json');
        fs.writeFileSync(f, JSON.stringify(limpios, null, 2), 'utf8');
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                for (const r of limpios) {
                    await client.query(`
                        INSERT INTO taller_rescates 
                        (id, folio, unidad, operador, telefono, carretera, kilometro, km, tramo, sentido, falla_reportada, tipo_falla, costo_estimado, costo_real, estado, estatus, mecanico_asignado, proveedor_externo, tiempo_llegada, tiempo_resolucion, hora_conclusion, notas, sucursal, fecha, hora_reporte, avances, raw_data, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            folio = EXCLUDED.folio,
                            unidad = EXCLUDED.unidad,
                            operador = EXCLUDED.operador,
                            telefono = EXCLUDED.telefono,
                            carretera = EXCLUDED.carretera,
                            kilometro = EXCLUDED.kilometro,
                            km = EXCLUDED.km,
                            tramo = EXCLUDED.tramo,
                            sentido = EXCLUDED.sentido,
                            falla_reportada = EXCLUDED.falla_reportada,
                            tipo_falla = EXCLUDED.tipo_falla,
                            costo_estimado = EXCLUDED.costo_estimado,
                            costo_real = EXCLUDED.costo_real,
                            estado = EXCLUDED.estado,
                            estatus = EXCLUDED.estatus,
                            mecanico_asignado = EXCLUDED.mecanico_asignado,
                            proveedor_externo = EXCLUDED.proveedor_externo,
                            tiempo_llegada = EXCLUDED.tiempo_llegada,
                            tiempo_resolucion = EXCLUDED.tiempo_resolucion,
                            hora_conclusion = EXCLUDED.hora_conclusion,
                            notas = EXCLUDED.notas,
                            sucursal = EXCLUDED.sucursal,
                            fecha = EXCLUDED.fecha,
                            hora_reporte = EXCLUDED.hora_reporte,
                            avances = EXCLUDED.avances,
                            raw_data = EXCLUDED.raw_data,
                            updated_at = CURRENT_TIMESTAMP;
                    `, [
                        String(r.id), r.folio || '', String(r.unidad || ''), r.operador || '', r.telefono_operador || r.telefono || '',
                        r.carretera || '', r.kilometro || '', r.km || '', r.tramo || '', r.sentido || '',
                        r.falla_reportada || r.falla || '', r.tipo_falla || 'Mecánica', Number(r.costo_estimado || r.costo) || 0,
                        Number(r.costo_real) || 0, r.estado || 'EN_CAMINO', r.estatus || r.estado || 'EN_CAMINO',
                        r.mecanico_asignado || r.mecanico || '', r.proveedor_externo || '', r.tiempo_llegada || '',
                        r.tiempo_resolucion || '', r.hora_conclusion || null, r.notas || '', r.sucursal || 'Apodaca',
                        r.fecha || '', r.hora_reporte || '', JSON.stringify(r.avances || []), JSON.stringify(r)
                    ]);
                }
                await client.query('COMMIT');
                return true;
            } catch (err) {
                await client.query('ROLLBACK');
                console.error('[PostgreSQL Save Rescates Error]:', err.message);
            } finally {
                client.release();
            }
        } catch(e) {}
    }
    return true;
}

async function guardarRescateTaller(rescate) {
    if (!rescate || !rescate.id) return false;
    if (String(rescate.unidad).trim() === '75') return false; // Bloquear permanentemente prueba de 75
    const rescates = await obtenerRescatesTaller();
    const idx = rescates.findIndex(r => String(r.id) === String(rescate.id));
    if (idx >= 0) {
        rescates[idx] = { ...rescates[idx], ...rescate };
    } else {
        rescates.unshift(rescate);
    }
    return await guardarRescatesTaller(rescates);
}

async function eliminarRescateTaller(id) {
    if (!id) return false;
    const rescates = await obtenerRescatesTaller();
    const filtrados = rescates.filter(r => String(r.id) !== String(id));
    
    try {
        const f = path.join(__dirname, 'taller_rescates.json');
        fs.writeFileSync(f, JSON.stringify(filtrados, null, 2), 'utf8');
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            await pool.query('DELETE FROM taller_rescates WHERE id = $1;', [String(id)]);
        } catch (err) {
            console.error('[PostgreSQL Delete Rescate Error]:', err.message);
        }
    }
    return true;
}

// MÓDULO DIÉSEL & RENDIMIENTOS
async function obtenerRegistrosDiesel(limit = 1000) {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM diesel_registros_rendimiento ORDER BY timestamp DESC LIMIT $1;', [limit]);
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    fecha: r.fecha,
                    unidad: r.unidad,
                    operador: r.operador,
                    ruta: r.ruta,
                    km_recorridos: Number(r.km_recorridos) || 0,
                    km_total: Number(r.km_total) || 0,
                    rend_ecm: Number(r.rend_ecm) || 0,
                    rend_fisico: Number(r.rend_fisico) || 0,
                    ecm: Number(r.ecm) || 0,
                    real_total: Number(r.real_total) || 0,
                    real_apodaca: Number(r.real_apodaca) || 0,
                    real_laredo: Number(r.real_laredo) || 0,
                    real_foraneo: Number(r.real_foraneo) || 0,
                    urea: Number(r.urea) || 0,
                    rend_urea: Number(r.rend_urea) || 0,
                    litros_ralenti: Number(r.litros_ralenti) || 0,
                    costo_diesel: Number(r.costo_diesel) || 0,
                    costo_urea: Number(r.costo_urea) || 0,
                    costo_ralenti: Number(r.costo_ralenti) || 0,
                    bono: Number(r.bono) || 0,
                    diferencia: Number(r.diferencia) || 0,
                    carga_manejo: Number(r.carga_manejo) || 0,
                    sellos: r.sellos,
                    comentarios_sellos: r.comentarios_sellos,
                    dialogo: r.dialogo,
                    auxiliar: r.auxiliar
                }));
            }
        } catch(e) {
            console.warn('[PostgreSQL Read Diesel Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const d = JSON.parse(fs.readFileSync(f, 'utf8'));
            return d.registros_rendimiento || [];
        }
    } catch(e) {}
    return [];
}

async function guardarRegistroDiesel(r) {
    if (!r || !r.unidad) return false;
    const numId = String(r.id || `d_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`);

    // Actualizar cache local
    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const cache = JSON.parse(fs.readFileSync(f, 'utf8'));
            cache.registros_rendimiento = cache.registros_rendimiento || [];
            const idx = cache.registros_rendimiento.findIndex(x => x.id === numId);
            if (idx >= 0) cache.registros_rendimiento[idx] = { ...cache.registros_rendimiento[idx], ...r };
            else cache.registros_rendimiento.unshift({ ...r, id: numId });
            fs.writeFileSync(f, JSON.stringify(cache, null, 2), 'utf8');
        }
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            const numCostoDiesel = typeof r.costo_diesel === 'string' ? Number(r.costo_diesel.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_diesel) || 0;
            const numBono = typeof r.bono === 'string' ? Number(r.bono.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.bono) || 0;
            const numCostoRalenti = typeof r.costo_ralenti === 'string' ? Number(r.costo_ralenti.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_ralenti) || 0;

            await pool.query(`
                INSERT INTO diesel_registros_rendimiento 
                (id, fecha, unidad, operador, ruta, km_recorridos, km_total, rend_ecm, rend_fisico, ecm, real_total, real_apodaca, real_laredo, real_foraneo, urea, rend_urea, litros_ralenti, costo_diesel, costo_ralenti, bono, diferencia, carga_manejo, sellos, comentarios_sellos, dialogo, auxiliar, raw_data, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    fecha = EXCLUDED.fecha,
                    unidad = EXCLUDED.unidad,
                    operador = EXCLUDED.operador,
                    ruta = EXCLUDED.ruta,
                    km_recorridos = EXCLUDED.km_recorridos,
                    km_total = EXCLUDED.km_total,
                    rend_ecm = EXCLUDED.rend_ecm,
                    rend_fisico = EXCLUDED.rend_fisico,
                    ecm = EXCLUDED.ecm,
                    real_total = EXCLUDED.real_total,
                    real_apodaca = EXCLUDED.real_apodaca,
                    real_laredo = EXCLUDED.real_laredo,
                    real_foraneo = EXCLUDED.real_foraneo,
                    urea = EXCLUDED.urea,
                    rend_urea = EXCLUDED.rend_urea,
                    litros_ralenti = EXCLUDED.litros_ralenti,
                    costo_diesel = EXCLUDED.costo_diesel,
                    costo_ralenti = EXCLUDED.costo_ralenti,
                    bono = EXCLUDED.bono,
                    diferencia = EXCLUDED.diferencia,
                    carga_manejo = EXCLUDED.carga_manejo,
                    sellos = EXCLUDED.sellos,
                    comentarios_sellos = EXCLUDED.comentarios_sellos,
                    dialogo = EXCLUDED.dialogo,
                    auxiliar = EXCLUDED.auxiliar,
                    raw_data = EXCLUDED.raw_data;
            `, [
                numId, r.fecha || '', String(r.unidad || ''), r.operador || '', r.ruta || '',
                Number(r.km_recorridos) || 0, Number(r.km_total) || 0, Number(r.rend_ecm) || 0, Number(r.rend_fisico) || 0,
                Number(r.ecm) || 0, Number(r.real_total) || 0, Number(r.real_apodaca) || 0, Number(r.real_laredo) || 0, Number(r.real_foraneo) || 0,
                Number(r.urea) || 0, Number(r.rend_urea) || 0, Number(r.litros_ralenti) || 0, numCostoDiesel, numCostoRalenti, numBono,
                Number(r.diferencia) || 0, Number(r.carga_manejo) || 0, r.sellos || '', r.comentarios_sellos || '', r.dialogo || '', r.auxiliar || '',
                JSON.stringify(r)
            ]);
            return true;
        } catch(e) {
            console.error('[PostgreSQL Save Diesel Error]:', e.message);
        }
    }
    return true;
}

// OPERADORES DE DIÉSEL
async function obtenerOperadoresDiesel() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM diesel_operadores WHERE activo = true ORDER BY nombre ASC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    nombre: r.nombre,
                    numero_empleado: r.numero_empleado,
                    activo: r.activo,
                    ruta_habitual: r.ruta_habitual
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Operadores Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const d = JSON.parse(fs.readFileSync(f, 'utf8'));
            return d.operadores || [];
        }
    } catch(e) {}
    return [];
}

async function guardarOperadorDiesel(op) {
    if (!op || !op.nombre) return false;
    const opId = String(op.id || op.numero_empleado || op.nombre.toLowerCase().replace(/\s+/g, '_'));

    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const cache = JSON.parse(fs.readFileSync(f, 'utf8'));
            cache.operadores = cache.operadores || [];
            const idx = cache.operadores.findIndex(x => String(x.id) === opId || x.nombre === op.nombre);
            if (idx >= 0) cache.operadores[idx] = { ...cache.operadores[idx], ...op };
            else cache.operadores.push({ ...op, id: opId });
            fs.writeFileSync(f, JSON.stringify(cache, null, 2), 'utf8');
        }
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            await pool.query(`
                INSERT INTO diesel_operadores (id, nombre, numero_empleado, activo, ruta_habitual, updated_at)
                VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    nombre = EXCLUDED.nombre,
                    numero_empleado = EXCLUDED.numero_empleado,
                    activo = EXCLUDED.activo,
                    ruta_habitual = EXCLUDED.ruta_habitual,
                    updated_at = CURRENT_TIMESTAMP;
            `, [opId, op.nombre, op.numero_empleado || '', op.activo !== false, op.ruta_habitual || '']);
            return true;
        } catch(e) {
            console.error('[PostgreSQL Save Operador Error]:', e.message);
        }
    }
    return true;
}

// AUTORIZACIONES DE DIÉSEL
async function obtenerAutorizacionesDiesel(limit = 100) {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM diesel_autorizaciones ORDER BY created_at DESC LIMIT $1;', [limit]);
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    fecha: r.fecha,
                    unidad: r.unidad,
                    operador: r.operador,
                    litros_autorizados: Number(r.litros_autorizados) || 0,
                    km_actual: Number(r.km_actual) || 0,
                    destino: r.destino,
                    estatus: r.estatus,
                    autorizador: r.autorizador
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Autorizaciones Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const d = JSON.parse(fs.readFileSync(f, 'utf8'));
            return d.autorizaciones || [];
        }
    } catch(e) {}
    return [];
}

async function guardarAutorizacionDiesel(aut) {
    if (!aut || !aut.unidad) return false;
    const autId = String(aut.id || `aut_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`);

    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const cache = JSON.parse(fs.readFileSync(f, 'utf8'));
            cache.autorizaciones = cache.autorizaciones || [];
            cache.autorizaciones.unshift({ ...aut, id: autId });
            fs.writeFileSync(f, JSON.stringify(cache, null, 2), 'utf8');
        }
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            await pool.query(`
                INSERT INTO diesel_autorizaciones (id, fecha, unidad, operador, litros_autorizados, km_actual, destino, estatus, autorizador, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    fecha = EXCLUDED.fecha,
                    unidad = EXCLUDED.unidad,
                    operador = EXCLUDED.operador,
                    litros_autorizados = EXCLUDED.litros_autorizados,
                    km_actual = EXCLUDED.km_actual,
                    destino = EXCLUDED.destino,
                    estatus = EXCLUDED.estatus,
                    autorizador = EXCLUDED.autorizador;
            `, [
                autId, aut.fecha || new Date().toISOString().slice(0, 10), String(aut.unidad), aut.operador || '',
                Number(aut.litros_autorizados) || 0, Number(aut.km_actual) || 0, aut.destino || '', aut.estatus || 'AUTORIZADO', aut.autorizador || ''
            ]);
            return true;
        } catch(e) {
            console.error('[PostgreSQL Save Autorizacion Error]:', e.message);
        }
    }
    return true;
}

// PIPAS Y RECARGAS DE DIÉSEL
async function obtenerPipasDiesel(limit = 100) {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM diesel_pipas ORDER BY created_at DESC LIMIT $1;', [limit]);
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    fecha: r.fecha,
                    litros_recibidos: Number(r.litros_recibidos) || 0,
                    proveedor: r.proveedor,
                    factura: r.factura,
                    costo_total: Number(r.costo_total) || 0,
                    notas: r.notas
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Pipas Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const d = JSON.parse(fs.readFileSync(f, 'utf8'));
            return d.registros_pipas || [];
        }
    } catch(e) {}
    return [];
}

async function guardarPipaDiesel(p) {
    if (!p) return false;
    const pId = String(p.id || `pipa_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`);

    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const cache = JSON.parse(fs.readFileSync(f, 'utf8'));
            cache.registros_pipas = cache.registros_pipas || [];
            cache.registros_pipas.unshift({ ...p, id: pId });
            fs.writeFileSync(f, JSON.stringify(cache, null, 2), 'utf8');
        }
    } catch(e) {}

    if (isPostgresAvailable && pool) {
        try {
            await pool.query(`
                INSERT INTO diesel_pipas (id, fecha, litros_recibidos, proveedor, factura, costo_total, notas, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    fecha = EXCLUDED.fecha,
                    litros_recibidos = EXCLUDED.litros_recibidos,
                    proveedor = EXCLUDED.proveedor,
                    factura = EXCLUDED.factura,
                    costo_total = EXCLUDED.costo_total,
                    notas = EXCLUDED.notas;
            `, [
                pId, p.fecha || new Date().toISOString().slice(0, 10), Number(p.litros_recibidos) || 0,
                p.proveedor || '', p.factura || '', Number(p.costo_total) || 0, p.notas || ''
            ]);
            return true;
        } catch(e) {
            console.error('[PostgreSQL Save Pipa Error]:', e.message);
        }
    }
    return true;
}

// ESTADÍSTICAS GERENCIALES DE DIÉSEL
async function obtenerStatsDiesel() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query(`
                SELECT 
                    COUNT(*) as total_registros,
                    COALESCE(SUM(km_recorridos), 0) as km_totales,
                    COALESCE(SUM(real_total), 0) as litros_totales,
                    COALESCE(ROUND(AVG(NULLIF(rend_fisico, 0)), 2), 0) as rend_fisico_promedio,
                    COALESCE(ROUND(AVG(NULLIF(rend_ecm, 0)), 2), 0) as rend_ecm_promedio,
                    COALESCE(SUM(costo_diesel), 0) as costo_diesel_total,
                    COALESCE(SUM(litros_ralenti), 0) as litros_ralenti_total,
                    COALESCE(SUM(costo_ralenti), 0) as costo_ralenti_total,
                    COALESCE(SUM(bono), 0) as bono_total
                FROM diesel_registros_rendimiento;
            `);
            if (res.rows.length > 0) {
                const r = res.rows[0];
                return {
                    total_registros: parseInt(r.total_registros) || 0,
                    km_totales: Number(r.km_totales) || 0,
                    litros_totales: Number(r.litros_totales) || 0,
                    rend_fisico_promedio: Number(r.rend_fisico_promedio) || 0,
                    rend_ecm_promedio: Number(r.rend_ecm_promedio) || 0,
                    costo_diesel_total: Number(r.costo_diesel_total) || 0,
                    litros_ralenti_total: Number(r.litros_ralenti_total) || 0,
                    costo_ralenti_total: Number(r.costo_ralenti_total) || 0,
                    bono_total: Number(r.bono_total) || 0
                };
            }
        } catch (e) {
            console.warn('[PostgreSQL Stats Diesel Error]:', e.message);
        }
    }

    try {
        const f = path.join(__dirname, 'diesel_local_cache.json');
        if (fs.existsSync(f)) {
            const d = JSON.parse(fs.readFileSync(f, 'utf8'));
            const recs = d.registros_rendimiento || [];
            let km = 0, lit = 0, sumRendF = 0, countRendF = 0, sumRendE = 0, countRendE = 0, cDiesel = 0, litRal = 0, cRal = 0, bono = 0;
            recs.forEach(r => {
                km += Number(r.km_recorridos) || 0;
                lit += Number(r.real_total) || 0;
                const rf = Number(r.rend_fisico) || 0;
                if (rf > 0) { sumRendF += rf; countRendF++; }
                const re = Number(r.rend_ecm) || 0;
                if (re > 0) { sumRendE += re; countRendE++; }
                const cd = typeof r.costo_diesel === 'string' ? Number(r.costo_diesel.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_diesel) || 0;
                cDiesel += cd;
                litRal += Number(r.litros_ralenti) || 0;
                const cr = typeof r.costo_ralenti === 'string' ? Number(r.costo_ralenti.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.costo_ralenti) || 0;
                cRal += cr;
                const b = typeof r.bono === 'string' ? Number(r.bono.replace(/[^0-9.-]+/g, '')) || 0 : Number(r.bono) || 0;
                bono += b;
            });
            return {
                total_registros: recs.length,
                km_totales: km,
                litros_totales: lit,
                rend_fisico_promedio: countRendF > 0 ? Math.round((sumRendF / countRendF) * 100) / 100 : 0,
                rend_ecm_promedio: countRendE > 0 ? Math.round((sumRendE / countRendE) * 100) / 100 : 0,
                costo_diesel_total: Math.round(cDiesel * 100) / 100,
                litros_ralenti_total: Math.round(litRal * 100) / 100,
                costo_ralenti_total: Math.round(cRal * 100) / 100,
                bono_total: Math.round(bono * 100) / 100
            };
        }
    } catch(e) {}

    return {
        total_registros: 0,
        km_totales: 0,
        litros_totales: 0,
        rend_fisico_promedio: 0,
        rend_ecm_promedio: 0,
        costo_diesel_total: 0,
        litros_ralenti_total: 0,
        costo_ralenti_total: 0,
        bono_total: 0
    };
}

// -------------------------------------------------------------------------
// 4. MÓDULO ALMACÉN Y CONTROL DE INVENTARIO
// -------------------------------------------------------------------------
async function obtenerAlmacenData() {
    if (!isPostgresAvailable || !pool) return null;
    try {
        const client = await pool.connect();
        try {
            const catRes = await client.query('SELECT * FROM almacen_catalog ORDER BY id_pieza ASC;');
            const catalog = {};
            catRes.rows.forEach(r => {
                catalog[r.id_pieza] = {
                    id: r.id_pieza,
                    numero_parte: r.numero_parte,
                    descripcion: r.descripcion,
                    marca: r.marca,
                    stock_actual: Number(r.stock_actual) || 0,
                    stock_minimo: Number(r.stock_minimo) || 0,
                    rack: r.rack || '',
                    nivel: r.nivel || '',
                    precio_unitario: Number(r.precio_unitario) || 0,
                    almacen: r.almacen || 'Almacén de Refacciones',
                    almacen_id: r.almacen_id || 'refacciones',
                    unidad: r.unidad_medida || 'PZ',
                    ...(r.datos_extra || {})
                };
            });

            const movRes = await client.query('SELECT * FROM almacen_movimientos ORDER BY timestamp ASC;');
            const movimientos = movRes.rows.map(r => ({
                id: r.id,
                tipo: r.tipo || 'S',
                folio: r.folio || '',
                fecha: r.fecha || '',
                hora: r.hora || '',
                id_pieza: r.id_pieza,
                numero_parte: r.numero_parte || '',
                descripcion: r.descripcion || '',
                marca: r.marca || '',
                cantidad: Number(r.cantidad) || 1,
                unidad_camion: r.unidad_camion || '',
                unidad: r.unidad_camion || '',
                solicitante: r.solicitante || '',
                precio_unitario: Number(r.precio_unitario) || 0,
                costo_total: Number(r.costo_total) || 0,
                factura: r.factura || '',
                proveedor: r.proveedor || '',
                ubicacion: r.ubicacion || '',
                motivo: r.motivo || '',
                anulado: Boolean(r.anulado),
                ...(r.datos_extra || {})
            }));

            const folRes = await client.query('SELECT * FROM almacen_folios_taller;');
            const folios_taller = folRes.rows.map(r => ({
                folio: r.folio,
                unidad: r.unidad,
                solicitante: r.solicitante,
                motivo: r.motivo,
                fecha: r.fecha,
                hora: r.hora,
                estado: r.estado
            }));

            return { catalog, movimientos, folios_taller };
        } finally {
            client.release();
        }
    } catch (e) {
        console.error('[PostgreSQL obtenerAlmacenData Error]:', e.message);
        return null;
    }
}

async function guardarAlmacenData(almData) {
    if (!isPostgresAvailable || !pool || !almData) return false;
    try {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const catalog = almData.catalog || {};
            const catEntries = Object.entries(catalog);
            const CAT_BATCH = 200;
            for (let i = 0; i < catEntries.length; i += CAT_BATCH) {
                const chunk = catEntries.slice(i, i + CAT_BATCH);
                const values = [];
                const placeholders = chunk.map(([idPieza, item], idx) => {
                    const base = idx * 13;
                    values.push(
                        String(idPieza), String(item.numero_parte || ''), String(item.descripcion || ''), String(item.marca || ''),
                        Number(item.stock_actual) || 0, Number(item.stock_minimo) || 0,
                        String(item.rack || ''), String(item.nivel || ''), Number(item.precio_unitario) || 0,
                        String(item.almacen || 'Almacén de Refacciones'), String(item.almacen_id || 'refacciones'),
                        String(item.unidad || item.unidad_medida || 'PZ'), JSON.stringify(item)
                    );
                    return `($${base+1}, $${base+2}, $${base+3}, $${base+4}, $${base+5}, $${base+6}, $${base+7}, $${base+8}, $${base+9}, $${base+10}, $${base+11}, $${base+12}, $${base+13}, CURRENT_TIMESTAMP)`;
                }).join(', ');

                await client.query(`
                    INSERT INTO almacen_catalog (
                        id_pieza, numero_parte, descripcion, marca, stock_actual, stock_minimo,
                        rack, nivel, precio_unitario, almacen, almacen_id, unidad_medida, datos_extra, updated_at
                    ) VALUES ${placeholders}
                    ON CONFLICT (id_pieza) DO UPDATE SET
                        numero_parte = EXCLUDED.numero_parte,
                        descripcion = EXCLUDED.descripcion,
                        marca = EXCLUDED.marca,
                        stock_actual = EXCLUDED.stock_actual,
                        stock_minimo = EXCLUDED.stock_minimo,
                        rack = EXCLUDED.rack,
                        nivel = EXCLUDED.nivel,
                        precio_unitario = EXCLUDED.precio_unitario,
                        almacen = EXCLUDED.almacen,
                        almacen_id = EXCLUDED.almacen_id,
                        unidad_medida = EXCLUDED.unidad_medida,
                        datos_extra = EXCLUDED.datos_extra,
                        updated_at = CURRENT_TIMESTAMP;
                `, values);
            }

            const rawMovs = almData.movimientos || almData.salidas || [];
            // Deduplicar por id para evitar conflicto doble dentro del mismo lote
            const movsById = new Map();
            for (const m of rawMovs) {
                if (m && m.id) movsById.set(String(m.id), m);
            }
            const movs = Array.from(movsById.values());
            const MOV_BATCH = 200;
            for (let i = 0; i < movs.length; i += MOV_BATCH) {
                const chunk = movs.slice(i, i + MOV_BATCH);
                const values = [];
                const placeholders = chunk.map((m, idx) => {
                    const base = idx * 20;
                    const pu = Number(m.costo_unitario !== undefined ? m.costo_unitario : m.precio_unitario) || 0;
                    const cantVal = (m.cantidad !== undefined && m.cantidad !== null && m.cantidad !== '') ? Number(m.cantidad) : 1;
                    const tot = Number(m.costo_total !== undefined ? m.costo_total : (m.total_costo !== undefined ? m.total_costo : (cantVal * pu))) || 0;
                    values.push(
                        String(m.id), String(m.tipo || 'S'), String(m.folio || ''), String(m.fecha || ''), String(m.hora || ''),
                        String(m.id_pieza || ''), String(m.numero_parte || ''), String(m.descripcion || ''), String(m.marca || ''),
                        cantVal, String(m.unidad_camion || m.unidad || ''), String(m.solicitante || ''),
                        pu, tot, String(m.factura || ''), String(m.proveedor || ''), String(m.ubicacion || ''), String(m.motivo || ''),
                        Boolean(m.anulado), JSON.stringify(m)
                    );
                    return `($${base+1}, $${base+2}, $${base+3}, $${base+4}, $${base+5}, $${base+6}, $${base+7}, $${base+8}, $${base+9}, $${base+10}, $${base+11}, $${base+12}, $${base+13}, $${base+14}, $${base+15}, $${base+16}, $${base+17}, $${base+18}, $${base+19}, $${base+20})`;
                }).join(', ');

                await client.query(`
                    INSERT INTO almacen_movimientos (
                        id, tipo, folio, fecha, hora, id_pieza, numero_parte, descripcion, marca,
                        cantidad, unidad_camion, solicitante, precio_unitario, costo_total, factura,
                        proveedor, ubicacion, motivo, anulado, datos_extra
                    ) VALUES ${placeholders}
                    ON CONFLICT (id) DO UPDATE SET
                        tipo = EXCLUDED.tipo,
                        folio = EXCLUDED.folio,
                        fecha = EXCLUDED.fecha,
                        hora = EXCLUDED.hora,
                        id_pieza = EXCLUDED.id_pieza,
                        numero_parte = EXCLUDED.numero_parte,
                        descripcion = EXCLUDED.descripcion,
                        marca = EXCLUDED.marca,
                        cantidad = EXCLUDED.cantidad,
                        unidad_camion = EXCLUDED.unidad_camion,
                        solicitante = EXCLUDED.solicitante,
                        precio_unitario = EXCLUDED.precio_unitario,
                        costo_total = EXCLUDED.costo_total,
                        factura = EXCLUDED.factura,
                        proveedor = EXCLUDED.proveedor,
                        ubicacion = EXCLUDED.ubicacion,
                        motivo = EXCLUDED.motivo,
                        anulado = EXCLUDED.anulado,
                        datos_extra = EXCLUDED.datos_extra;
                `, values);
            }
            await client.query('COMMIT');
            return true;
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    } catch (e) {
        console.error('[PostgreSQL guardarAlmacenData Error]:', e.message);
        return false;
    }
}

// SINCRONIZACIÓN INVERSA (POSTGRESQL -> DISCO LOCAL PARA COMPATIBILIDAD 100%)
async function sincronizarTodoHaciaDisco(rootDir = __dirname) {
    if (!isPostgresAvailable || !pool) return false;
    try {
        await aplicarDepuracionFantasmas20261224(rootDir).catch(() => false);
        const unidades = await obtenerUnidadesTaller();
        if (Array.isArray(unidades) && unidades.length > 0) {
            fs.writeFileSync(path.join(rootDir, 'taller_db.json'), JSON.stringify(unidades, null, 2), 'utf8');
            console.log(`[ERP Sync] ${unidades.length} unidades actualizadas desde PostgreSQL a disco local.`);
        }
        try {
            const pgBits = await obtenerBitacorasTaller();
            if (Array.isArray(pgBits) && pgBits.length > 0) {
                const bitFile = path.join(rootDir, 'taller_bitacoras_historico.json');
                let diskBits = [];
                if (fs.existsSync(bitFile)) {
                    try { diskBits = JSON.parse(fs.readFileSync(bitFile, 'utf8')) || []; } catch(e) {}
                }
                const byFecha = new Map();
                diskBits.forEach(b => { if (b && b.fecha) byFecha.set(String(b.fecha), b); });
                pgBits.forEach(b => { if (b && b.fecha) byFecha.set(String(b.fecha), b); });
                const mergedBits = Array.from(byFecha.values()).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
                fs.writeFileSync(bitFile, JSON.stringify(mergedBits, null, 2), 'utf8');
                console.log(`[ERP Sync] ${mergedBits.length} bitácoras diarias sincronizadas desde PostgreSQL.`);
            }
        } catch (eBit) {
            console.warn('[ERP Sync] Error al descargar bitácoras:', eBit.message);
        }
        const remolques = await obtenerRemolquesTaller();
        if (Array.isArray(remolques) && remolques.length > 0) {
            fs.writeFileSync(path.join(rootDir, 'taller_remolques.json'), JSON.stringify(remolques, null, 2), 'utf8');
            console.log(`[ERP Sync] ${remolques.length} remolques actualizados desde PostgreSQL a disco local.`);
        }
        // Descargar también unidades archivadas desde PostgreSQL a disco local (taller_unidades + taller_unidades_archivadas)
        try {
            const archList = await obtenerUnidadesArchivadasTaller();
            if (Array.isArray(archList) && archList.length > 0) {
                fs.writeFileSync(path.join(rootDir, 'taller_unidades_archivadas.json'), JSON.stringify(archList, null, 2), 'utf8');
                console.log(`[ERP Sync] ${archList.length} unidades archivadas descargadas desde PostgreSQL.`);
            }
        } catch (eArch) {
            console.warn('[ERP Sync] Error al descargar archivadas:', eArch.message);
        }

        const rescates = await obtenerRescatesTaller();
        if (Array.isArray(rescates) && rescates.length > 0) {
            const limpios = rescates.filter(r => String(r.unidad).trim() !== '75');
            fs.writeFileSync(path.join(rootDir, 'taller_rescates.json'), JSON.stringify(limpios, null, 2), 'utf8');
            console.log(`[ERP Sync] ${limpios.length} rescates carreteros actualizados desde PostgreSQL a disco local.`);
        }
        const alm = await obtenerAlmacenData();
        if (alm && alm.catalog && Object.keys(alm.catalog).length > 0) {
            const fPath = path.join(rootDir, 'almacen_datos.json');
            let existing = {};
            if (fs.existsSync(fPath)) {
                try { existing = JSON.parse(fs.readFileSync(fPath, 'utf8')); } catch(e) {}
            }
            const combined = { ...existing, catalog: alm.catalog, movimientos: alm.movimientos };
            if (alm.folios_taller && alm.folios_taller.length > 0) combined.folios_taller = alm.folios_taller;
            fs.writeFileSync(fPath, JSON.stringify(combined, null, 2), 'utf8');
            console.log(`[ERP Sync] Almacén (${Object.keys(alm.catalog).length} productos, ${alm.movimientos.length} movs) sincronizado desde PostgreSQL.`);
        }
        return true;
    } catch(e) {
        console.error('[ERP Sync Error]:', e.message);
        return false;
    }
}

// Inicialización de arranque segura
async function init() {
    if (isInitialized) return;
    isInitialized = true;
    if (isPostgresAvailable && pool) {
        const ok = await inicializarEsquemaPostgres();
        if (ok) {
            await sembrarDatosInicialesSiVacio();
            await sincronizarTodoHaciaDisco();
        }
    }
}

// Ejecutar init al requerir
init().catch(err => console.error('[Database Init Error]:', err));


// OBTENER UNIDADES ARCHIVADAS / LIBERADAS CON EXPEDIENTE CLÍNICO COMPLETO
async function obtenerUnidadesArchivadasTaller() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_unidades WHERE archivada = true ORDER BY updated_at DESC;');
            const resExtra = await pool.query('SELECT * FROM taller_unidades_archivadas ORDER BY updated_at DESC;');
            const mapRow = (r) => ({
                id: r.id,
                sucursal: r.sucursal,
                estado: r.estado,
                defecto: r.defecto,
                reporte: r.reporte,
                notas: r.notas,
                costo: Number(r.costo) || 0,
                costo_refacciones: Number(r.costo_refacciones) || 0,
                costo_preventivo: Number(r.costo_preventivo) || 0,
                costo_correctivo: Number(r.costo_correctivo) || 0,
                tipo_procedimiento: r.tipo_procedimiento,
                folio_almacen: r.folio_almacen,
                fecha_ingreso: r.fecha_ingreso || null,
                fecha_listo: r.fecha_listo || null,
                fecha_salida: r.fecha_salida || '',
                hora_salida: r.hora_salida || '',
                motivo_salida: r.motivo_salida || 'Salida de taller / Asignada a viaje',
                notas_salida: r.notas_salida || '',
                km_salida: r.km_salida || null,
                proveedor_externo: (r.datos_extra && r.datos_extra.proveedor_externo) || undefined,
                factura_externa: (r.datos_extra && r.datos_extra.factura_externa) || undefined,
                costo_externo: (r.datos_extra && r.datos_extra.costo_externo !== undefined) ? Number(r.datos_extra.costo_externo) || 0 : undefined,
                proveedores_detalle: (r.datos_extra && Array.isArray(r.datos_extra.proveedores_detalle)) ? r.datos_extra.proveedores_detalle : undefined,
                operador: (r.datos_extra && r.datos_extra.operador) || undefined,
                responsable: (r.datos_extra && r.datos_extra.responsable) || undefined,
                archivada: true,
                avances: r.avances || [],
                piezas: r.piezas || [],
                historial: r.historial || []
            });
            const mapaArch = new Map();
            res.rows.forEach(r => mapaArch.set(String(r.id).trim().toUpperCase(), mapRow(r)));
            resExtra.rows.forEach(r => mapaArch.set(String(r.id).trim().toUpperCase(), mapRow(r)));
            if (mapaArch.size > 0) {
                return Array.from(mapaArch.values());
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Archivadas Error]:', e.message);
        }
    }
    try {
        const f = path.join(__dirname, 'taller_unidades_archivadas.json');
        if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch(e) {}
    return [];
}

async function guardarUnidadesArchivadasTaller(archivadas) {
    if (!Array.isArray(archivadas)) return false;
    try {
        const f = path.join(__dirname, 'taller_unidades_archivadas.json');
        fs.writeFileSync(f, JSON.stringify(archivadas, null, 2), 'utf8');
    } catch (e) {}

    if (isPostgresAvailable && pool) {
        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const activeBoardRes = await client.query('SELECT id FROM taller_unidades WHERE archivada = false;');
                const activeIds = new Set(activeBoardRes.rows.map(r => String(r.id).trim().toUpperCase()));

                for (const u of archivadas) {
                    const extra = {
                        categoriaFalla: u.categoriaFalla || null,
                        fechaRefaccion: u.fechaRefaccion || null,
                        proveedor_externo: u.proveedor_externo || null,
                        factura_externa: u.factura_externa || null,
                        costo_externo: Number(u.costo_externo) || 0,
                        proveedores_detalle: Array.isArray(u.proveedores_detalle) ? u.proveedores_detalle : null,
                        operador: u.operador || null,
                        responsable: u.responsable || null
                    };
                    const params = [
                        String(u.id), u.sucursal || 'Apodaca', u.estado || 'listo', u.defecto || '', u.reporte || '', u.notas || '',
                        Number(u.costo) || 0, Number(u.costo_refacciones) || 0, Number(u.costo_preventivo) || 0, Number(u.costo_correctivo) || 0,
                        u.tipo_procedimiento || 'correctivo', u.folio_almacen || null, u.fecha_ingreso || null, u.fecha_listo || null,
                        u.fecha_salida || null, u.hora_salida || null, u.motivo_salida || null, u.notas_salida || null,
                        u.km_salida ? Number(u.km_salida) : null,
                        JSON.stringify(u.avances || []), JSON.stringify(u.piezas || []), JSON.stringify(u.historial || []), JSON.stringify(extra)
                    ];
                    await client.query(`
                        INSERT INTO taller_unidades_archivadas
                        (id, sucursal, estado, defecto, reporte, notas, costo, costo_refacciones, costo_preventivo, costo_correctivo, tipo_procedimiento, folio_almacen, fecha_ingreso, fecha_listo, fecha_salida, hora_salida, motivo_salida, notas_salida, km_salida, avances, piezas, historial, datos_extra, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            sucursal = EXCLUDED.sucursal,
                            estado = EXCLUDED.estado,
                            defecto = EXCLUDED.defecto,
                            reporte = EXCLUDED.reporte,
                            notas = EXCLUDED.notas,
                            costo = EXCLUDED.costo,
                            costo_refacciones = EXCLUDED.costo_refacciones,
                            costo_preventivo = EXCLUDED.costo_preventivo,
                            costo_correctivo = EXCLUDED.costo_correctivo,
                            tipo_procedimiento = EXCLUDED.tipo_procedimiento,
                            folio_almacen = EXCLUDED.folio_almacen,
                            fecha_ingreso = COALESCE(EXCLUDED.fecha_ingreso, taller_unidades_archivadas.fecha_ingreso),
                            fecha_listo = COALESCE(EXCLUDED.fecha_listo, taller_unidades_archivadas.fecha_listo),
                            fecha_salida = EXCLUDED.fecha_salida,
                            hora_salida = EXCLUDED.hora_salida,
                            motivo_salida = EXCLUDED.motivo_salida,
                            notas_salida = EXCLUDED.notas_salida,
                            km_salida = EXCLUDED.km_salida,
                            avances = EXCLUDED.avances,
                            piezas = EXCLUDED.piezas,
                            historial = EXCLUDED.historial,
                            datos_extra = EXCLUDED.datos_extra,
                            updated_at = CURRENT_TIMESTAMP;
                    `, params);

                    // Solo marcar archivada=true en taller_unidades si NO tiene una tarjeta activa (ej. A Considerar en ruta)
                    if (!activeIds.has(String(u.id).trim().toUpperCase())) {
                        await client.query(`
                            INSERT INTO taller_unidades
                            (id, sucursal, estado, defecto, reporte, notas, costo, costo_refacciones, costo_preventivo, costo_correctivo, tipo_procedimiento, folio_almacen, fecha_ingreso, fecha_listo, fecha_salida, hora_salida, motivo_salida, notas_salida, km_salida, archivada, avances, piezas, historial, datos_extra, updated_at)
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, true, $20, $21, $22, $23, CURRENT_TIMESTAMP)
                            ON CONFLICT (id) DO UPDATE SET
                                sucursal = EXCLUDED.sucursal,
                                estado = EXCLUDED.estado,
                                defecto = EXCLUDED.defecto,
                                reporte = EXCLUDED.reporte,
                                notas = EXCLUDED.notas,
                                costo = EXCLUDED.costo,
                                costo_refacciones = EXCLUDED.costo_refacciones,
                                costo_preventivo = EXCLUDED.costo_preventivo,
                                costo_correctivo = EXCLUDED.costo_correctivo,
                                tipo_procedimiento = EXCLUDED.tipo_procedimiento,
                                folio_almacen = EXCLUDED.folio_almacen,
                                fecha_ingreso = COALESCE(EXCLUDED.fecha_ingreso, taller_unidades.fecha_ingreso),
                                fecha_listo = COALESCE(EXCLUDED.fecha_listo, taller_unidades.fecha_listo),
                                fecha_salida = EXCLUDED.fecha_salida,
                                hora_salida = EXCLUDED.hora_salida,
                                motivo_salida = EXCLUDED.motivo_salida,
                                notas_salida = EXCLUDED.notas_salida,
                                km_salida = EXCLUDED.km_salida,
                                archivada = true,
                                avances = EXCLUDED.avances,
                                piezas = EXCLUDED.piezas,
                                historial = EXCLUDED.historial,
                                datos_extra = EXCLUDED.datos_extra,
                                updated_at = CURRENT_TIMESTAMP;
                        `, params);
                    }
                }
                await client.query('COMMIT');
                return true;
            } catch (err) {
                await client.query('ROLLBACK');
                console.error('[PostgreSQL Save Archivadas Error]:', err.message);
            } finally {
                client.release();
            }
        } catch(e) {}
    }
    return true;
}

async function eliminarUnidadArchivadaTaller(unitId) {
    if (!unitId || !isPostgresAvailable || !pool) return false;
    try {
        await pool.query('DELETE FROM taller_unidades_archivadas WHERE TRIM(UPPER(id)) = TRIM(UPPER($1));', [String(unitId)]);
        return true;
    } catch (e) {
        console.error('[PostgreSQL Delete Archivada Error]:', e.message);
        return false;
    }
}

async function obtenerBitacorasTaller() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_bitacoras ORDER BY fecha DESC, created_at DESC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => ({
                    id: r.id,
                    fecha: r.fecha,
                    hora: r.hora,
                    titulo: r.titulo,
                    responsable: r.responsable,
                    resumen: r.resumen || {},
                    notas_cierre: r.notas_cierre || '',
                    movimientos: Array.isArray(r.movimientos) ? r.movimientos : [],
                    unidades: Array.isArray(r.unidades) ? r.unidades : []
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Bitacoras Error]:', e.message);
        }
    }
    return null;
}

async function guardarBitacorasTaller(bitacoras) {
    if (!Array.isArray(bitacoras) || bitacoras.length === 0) return false;
    if (isPostgresAvailable && pool) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            for (const b of bitacoras) {
                if (!b || !b.fecha) continue;
                const bid = String(b.id || `snap_${String(b.fecha).replace(/-/g, '')}_2359`);
                await client.query(`
                    INSERT INTO taller_bitacoras
                    (id, fecha, hora, titulo, responsable, resumen, notas_cierre, movimientos, unidades)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
                    ON CONFLICT (id) DO UPDATE SET
                        fecha = EXCLUDED.fecha,
                        hora = EXCLUDED.hora,
                        titulo = EXCLUDED.titulo,
                        responsable = EXCLUDED.responsable,
                        resumen = EXCLUDED.resumen,
                        notas_cierre = EXCLUDED.notas_cierre,
                        movimientos = EXCLUDED.movimientos,
                        unidades = EXCLUDED.unidades;
                `, [
                    bid,
                    String(b.fecha),
                    String(b.hora || '23:59:59'),
                    b.titulo || '',
                    b.responsable || '',
                    JSON.stringify(b.resumen || {}),
                    b.notas_cierre || '',
                    JSON.stringify(Array.isArray(b.movimientos) ? b.movimientos : []),
                    JSON.stringify(Array.isArray(b.unidades) ? b.unidades : [])
                ]);
            }
            await client.query('COMMIT');
            return true;
        } catch (err) {
            await client.query('ROLLBACK');
            console.error('[PostgreSQL Save Bitacoras Error]:', err.message);
        } finally {
            client.release();
        }
    }
    return false;
}

let depuracionPromise20261224 = null;

async function aplicarDepuracionFantasmas20261224(rootDir = __dirname) {
    if (!isPostgresAvailable || !pool) return false;
    if (depuracionPromise20261224) return depuracionPromise20261224;
    depuracionPromise20261224 = (async () => {
    const CLAVE_MIGRACION = 'taller_depuracion_fantasmas_20261224';
    const client = await pool.connect();
    try {
        const chk = await client.query('SELECT valor FROM diesel_config WHERE clave = $1;', [CLAVE_MIGRACION]);
        if (chk.rows.length > 0 && (chk.rows[0].valor === 'DONE' || (chk.rows[0].valor && chk.rows[0].valor.done === true))) {
            return false;
        }

        await client.query('BEGIN');

        // 1. Retirar del tablero activo las 8 unidades fantasma confirmadas (sin estampar fecha de salida falsa de hoy)
        const fantasmas = {
            '68': { fecha_salida: '17/11/2026', hora_salida: '05:39 p.m.', motivo_salida: 'Salida previa registrada (#4062) — depurada del tablero' },
            '83': { fecha_salida: '19/11/2026', hora_salida: '05:44 p.m.', motivo_salida: 'Salida previa registrada (#4077) — depurada del tablero' },
            '11': { fecha_salida: '10/12/2026', hora_salida: '11:07 a.m.', motivo_salida: 'Salida previa registrada — depurada del tablero' },
            '30': { fecha_salida: '21/12/2026', hora_salida: '04:26 p.m.', motivo_salida: 'Salida previa registrada (#4214) — depurada del tablero' },
            '06': { fecha_salida: '1/12/2026', hora_salida: '', motivo_salida: 'Unidad en ruta (Puebla) — depurada del tablero' },
            '008': { fecha_salida: '', hora_salida: '', motivo_salida: 'Unidad en ruta (Querétaro) — depurada del tablero' },
            '2505': { fecha_salida: '4/12/2026', hora_salida: '', motivo_salida: 'Unidad en ruta tras PM del 04/12 — depurada del tablero' },
            '80': { fecha_salida: '21/12/2026', hora_salida: '', motivo_salida: 'Unidad en ruta (Querétaro) — depurada del tablero' }
        };

        for (const [uid, meta] of Object.entries(fantasmas)) {
            const resU = await client.query('SELECT * FROM taller_unidades WHERE id = $1 LIMIT 1;', [uid]);
            if (resU.rows.length > 0) {
                const row = resU.rows[0];
                // Resguardar si recibió un ingreso/evento nuevo real el 24/12/2026 o posterior
                const histStr = JSON.stringify(row.historial || []);
                const avStr = JSON.stringify(row.avances || []);
                const ingresoStr = String(row.fecha_ingreso || '');
                const esNuevaHoy = ingresoStr.includes('2026-12-24') || histStr.includes('24/12/2026') || avStr.includes('24/12/2026');
                if (!esNuevaHoy && row.archivada === false) {
                    await client.query(`
                        UPDATE taller_unidades
                        SET archivada = true,
                            fecha_salida = $2,
                            hora_salida = $3,
                            motivo_salida = $4,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE id = $1;
                    `, [uid, meta.fecha_salida, meta.hora_salida, meta.motivo_salida]);

                    await client.query(`
                        INSERT INTO taller_unidades_archivadas
                        (id, sucursal, estado, defecto, reporte, notas, costo, costo_refacciones, costo_preventivo, costo_correctivo, tipo_procedimiento, folio_almacen, fecha_ingreso, fecha_listo, fecha_salida, hora_salida, motivo_salida, notas_salida, km_salida, avances, piezas, historial, datos_extra, updated_at)
                        VALUES ($1, $2, 'listo', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, CURRENT_TIMESTAMP)
                        ON CONFLICT (id) DO UPDATE SET
                            folio_almacen = COALESCE(EXCLUDED.folio_almacen, taller_unidades_archivadas.folio_almacen),
                            fecha_salida = EXCLUDED.fecha_salida,
                            hora_salida = EXCLUDED.hora_salida,
                            motivo_salida = EXCLUDED.motivo_salida,
                            avances = EXCLUDED.avances,
                            piezas = EXCLUDED.piezas,
                            historial = EXCLUDED.historial,
                            updated_at = CURRENT_TIMESTAMP;
                    `, [
                        uid, row.sucursal || 'Apodaca', row.defecto || '', row.reporte || '', row.notas || '',
                        Number(row.costo) || 0, Number(row.costo_refacciones) || 0, Number(row.costo_preventivo) || 0, Number(row.costo_correctivo) || 0,
                        row.tipo_procedimiento || 'correctivo', row.folio_almacen || null, row.fecha_ingreso || null, row.fecha_listo || null,
                        meta.fecha_salida, meta.hora_salida, meta.motivo_salida, row.notas_salida || '',
                        (row.km_salida !== null && row.km_salida !== undefined && String(row.km_salida).trim() !== '' && !isNaN(Number(row.km_salida))) ? Number(row.km_salida) : null,
                        JSON.stringify(Array.isArray(row.avances) ? row.avances : []), JSON.stringify(Array.isArray(row.piezas) ? row.piezas : []), JSON.stringify(Array.isArray(row.historial) ? row.historial : []), JSON.stringify((row.datos_extra && typeof row.datos_extra === 'object') ? row.datos_extra : {})
                    ]);
                }
            }
        }

        // 2. Revertir sello falso del 23/12/2026 en las 5 unidades liberadas manualmente ese día (75, 94, 41, 48, 81)
        const correcciones23 = {
            '75': { fecha_salida: '19/11/2026', hora_salida: '09:42 p.m.', motivo_salida: 'Salida previa registrada (#4110) — corregida sin fecha del 23/12' },
            '94': { fecha_salida: '21/11/2026', hora_salida: '06:46 p.m.', motivo_salida: 'Salida previa registrada (#4117) — corregida sin fecha del 23/12' },
            '41': { fecha_salida: '11/12/2026', hora_salida: '', motivo_salida: 'Salida previa (corregida, no salió el 23/12/2026)' },
            '48': { fecha_salida: '17/12/2026', hora_salida: '', motivo_salida: 'Salida previa (corregida, no salió el 23/12/2026)' },
            '81': { fecha_salida: '', hora_salida: '', motivo_salida: 'Salida previa (corregida, no salió el 23/12/2026)' }
        };

        const limpiarRegistros23 = (avancesArr, histArr) => {
            const avLimpios = (Array.isArray(avancesArr) ? avancesArr : []).filter(a => {
                if (!a) return false;
                const f = String(a.fecha || '').trim();
                const txt = String(a.texto || '').toLowerCase();
                return !(f === '23/12/2026' && txt.includes('unidad liberada de taller'));
            });
            const histLimpios = (Array.isArray(histArr) ? histArr : []).filter(h => {
                if (!h) return false;
                const f = String(h.fecha || '').trim();
                const t = String(h.tipo || '');
                return !(f.startsWith('23/12/2026') && t === 'liberacion');
            });
            return { avLimpios, histLimpios };
        };

        for (const [uid, meta] of Object.entries(correcciones23)) {
            const resU = await client.query('SELECT avances, historial, folio_almacen FROM taller_unidades WHERE id = $1 LIMIT 1;', [uid]);
            if (resU.rows.length > 0) {
                const { avLimpios, histLimpios } = limpiarRegistros23(resU.rows[0].avances, resU.rows[0].historial);
                await client.query(`
                    UPDATE taller_unidades
                    SET archivada = true,
                        fecha_salida = $2,
                        hora_salida = $3,
                        motivo_salida = $4,
                        avances = $5,
                        historial = $6,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1;
                `, [uid, meta.fecha_salida, meta.hora_salida, meta.motivo_salida, JSON.stringify(avLimpios), JSON.stringify(histLimpios)]);
            }

            const resA = await client.query('SELECT avances, historial FROM taller_unidades_archivadas WHERE id = $1 LIMIT 1;', [uid]);
            if (resA.rows.length > 0) {
                const { avLimpios, histLimpios } = limpiarRegistros23(resA.rows[0].avances, resA.rows[0].historial);
                await client.query(`
                    UPDATE taller_unidades_archivadas
                    SET fecha_salida = $2,
                        hora_salida = $3,
                        motivo_salida = $4,
                        avances = $5,
                        historial = $6,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = $1;
                `, [uid, meta.fecha_salida, meta.hora_salida, meta.motivo_salida, JSON.stringify(avLimpios), JSON.stringify(histLimpios)]);
            }

            await client.query(`
                UPDATE almacen_folios_taller
                SET fecha = $2,
                    hora = $3
                WHERE TRIM(unidad) = $1 AND TRIM(COALESCE(fecha, '')) = '23/12/2026';
            `, [uid, meta.fecha_salida || '', meta.hora_salida || '']);
        }

        await client.query(`
            INSERT INTO diesel_config (clave, valor)
            VALUES ($1, '"DONE"'::jsonb)
            ON CONFLICT (clave) DO UPDATE SET valor = '"DONE"'::jsonb, updated_at = CURRENT_TIMESTAMP;
        `, [CLAVE_MIGRACION]);

        await client.query('COMMIT');
        console.log('[ERP Migration] Depuración de 8 unidades fantasma y corrección de fechas del 23/12 aplicada en PostgreSQL.');
        return true;
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('[ERP Migration Depuración Error]:', err.message);
        return false;
    } finally {
        client.release();
    }
    })();
    return depuracionPromise20261224;
}

const GASTOS_SEMANALES_LOCAL_FILE = path.join(__dirname, 'taller_gastos_semanales.json');
const GASTOS_HISTORICO_SEED_FILE = path.join(__dirname, 'taller_gastos_historico_2026.json');

function leerGastosSemanalesLocales() {
    if (fs.existsSync(GASTOS_SEMANALES_LOCAL_FILE)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(GASTOS_SEMANALES_LOCAL_FILE, 'utf8'));
            if (Array.isArray(parsed)) return parsed;
            if (parsed && Array.isArray(parsed.registros)) return parsed.registros;
        } catch (e) {}
    }
    if (fs.existsSync(GASTOS_HISTORICO_SEED_FILE)) {
        try {
            const seed = JSON.parse(fs.readFileSync(GASTOS_HISTORICO_SEED_FILE, 'utf8'));
            if (seed && Array.isArray(seed.registros)) return seed.registros;
        } catch (e) {}
    }
    return [];
}

async function obtenerGastosSemanales() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_gastos_semanales ORDER BY fecha ASC, id ASC;');
            if (res.rows.length > 0) {
                return res.rows.map(r => {
                    const raw = (r.raw_data && typeof r.raw_data === 'object') ? r.raw_data : {};
                    return {
                        ...raw,
                        id: r.id,
                        categoria: r.categoria || raw.categoria || 'CORRECTIVO',
                        ref: r.ref !== null && r.ref !== undefined ? r.ref : (raw.ref || ''),
                        mes: r.mes || raw.mes || '',
                        semana_num: Number(r.semana_num) || Number(raw.semana_num) || 0,
                        semana_rango: r.semana_rango || raw.semana_rango || '',
                        folio: r.folio || raw.folio || '',
                        fecha: r.fecha || raw.fecha || '',
                        economico: r.economico || raw.economico || '',
                        operador: r.operador || raw.operador || '',
                        tipo_servicio: r.tipo_servicio || raw.tipo_servicio || '',
                        status: r.status || raw.status || 'listo',
                        fecha_compromiso: r.fecha_compromiso || raw.fecha_compromiso || '',
                        responsable: r.responsable || raw.responsable || '',
                        ubicacion: r.ubicacion || raw.ubicacion || '',
                        proveedores: Array.isArray(r.proveedores) ? r.proveedores : (raw.proveedores || []),
                        piezas: r.piezas || raw.piezas || '',
                        cantidad: Number(r.cantidad) || 1,
                        total: Number(r.total) || 0,
                        diagnostico: r.diagnostico || raw.diagnostico || '',
                        comentarios: r.comentarios || raw.comentarios || '',
                        origen: r.origen || raw.origen || 'manual'
                    };
                });
            }
        } catch (err) {
            console.error('[PostgreSQL Error obtenerGastosSemanales]:', err.message);
        }
    }
    return leerGastosSemanalesLocales();
}

async function guardarGastoSemanal(reg) {
    if (!reg || !reg.id) return false;
    const item = {
        ...reg,
        id: String(reg.id),
        categoria: String(reg.categoria || 'CORRECTIVO').toUpperCase(),
        ref: String(reg.ref || ''),
        mes: String(reg.mes || '').toUpperCase(),
        semana_num: Number(reg.semana_num) || 0,
        semana_rango: String(reg.semana_rango || ''),
        folio: String(reg.folio || ''),
        fecha: String(reg.fecha || ''),
        economico: String(reg.economico || ''),
        operador: String(reg.operador || ''),
        tipo_servicio: String(reg.tipo_servicio || ''),
        status: String(reg.status || 'listo'),
        fecha_compromiso: String(reg.fecha_compromiso || ''),
        responsable: String(reg.responsable || ''),
        ubicacion: String(reg.ubicacion || 'Apodaca'),
        proveedores: Array.isArray(reg.proveedores) ? reg.proveedores : [],
        piezas: String(reg.piezas || ''),
        cantidad: Number(reg.cantidad) || 1,
        total: Number(reg.total) || 0,
        diagnostico: String(reg.diagnostico || ''),
        comentarios: String(reg.comentarios || ''),
        origen: String(reg.origen || 'manual')
    };
    const lista = leerGastosSemanalesLocales();
    const idx = lista.findIndex(x => String(x.id) === item.id);
    if (idx !== -1) lista[idx] = item;
    else lista.push(item);
    try { fs.writeFileSync(GASTOS_SEMANALES_LOCAL_FILE, JSON.stringify({ registros: lista }, null, 2), 'utf8'); } catch (e) {}

    if (isPostgresAvailable && pool) {
        try {
            await pool.query(`
                INSERT INTO taller_gastos_semanales
                (id, categoria, ref, mes, semana_num, semana_rango, folio, fecha, economico, operador, tipo_servicio, status, fecha_compromiso, responsable, ubicacion, proveedores, piezas, cantidad, total, diagnostico, comentarios, origen, raw_data, updated_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, CURRENT_TIMESTAMP)
                ON CONFLICT (id) DO UPDATE SET
                    categoria = EXCLUDED.categoria,
                    ref = EXCLUDED.ref,
                    mes = EXCLUDED.mes,
                    semana_num = EXCLUDED.semana_num,
                    semana_rango = EXCLUDED.semana_rango,
                    folio = EXCLUDED.folio,
                    fecha = EXCLUDED.fecha,
                    economico = EXCLUDED.economico,
                    operador = EXCLUDED.operador,
                    tipo_servicio = EXCLUDED.tipo_servicio,
                    status = EXCLUDED.status,
                    fecha_compromiso = EXCLUDED.fecha_compromiso,
                    responsable = EXCLUDED.responsable,
                    ubicacion = EXCLUDED.ubicacion,
                    proveedores = EXCLUDED.proveedores,
                    piezas = EXCLUDED.piezas,
                    cantidad = EXCLUDED.cantidad,
                    total = EXCLUDED.total,
                    diagnostico = EXCLUDED.diagnostico,
                    comentarios = EXCLUDED.comentarios,
                    origen = EXCLUDED.origen,
                    raw_data = EXCLUDED.raw_data,
                    updated_at = CURRENT_TIMESTAMP;
            `, [
                item.id, item.categoria, item.ref, item.mes, item.semana_num, item.semana_rango,
                item.folio, item.fecha, item.economico, item.operador, item.tipo_servicio, item.status,
                item.fecha_compromiso, item.responsable, item.ubicacion, JSON.stringify(item.proveedores),
                item.piezas, item.cantidad, item.total, item.diagnostico, item.comentarios,
                item.origen, JSON.stringify(item)
            ]);
        } catch (err) {
            console.error('[PostgreSQL Error guardarGastoSemanal]:', err.message);
        }
    }
    return true;
}

async function eliminarGastoSemanal(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return false;
    const lista = leerGastosSemanalesLocales().filter(x => String(x.id) !== targetId);
    try { fs.writeFileSync(GASTOS_SEMANALES_LOCAL_FILE, JSON.stringify({ registros: lista }, null, 2), 'utf8'); } catch (e) {}
    if (isPostgresAvailable && pool) {
        try {
            await pool.query('DELETE FROM taller_gastos_semanales WHERE id = $1;', [targetId]);
        } catch (err) {
            console.error('[PostgreSQL Error eliminarGastoSemanal]:', err.message);
        }
    }
    return true;
}

async function obtenerPreventivosSnapshot() {
    if (isPostgresAvailable && pool) {
        try {
            const res = await pool.query('SELECT * FROM taller_preventivos ORDER BY unidad ASC;');
            if (res.rows && res.rows.length > 0) {
                return res.rows.map(r => ({
                    unidad: String(r.unidad).trim(),
                    division: r.division || 'RL',
                    marca: r.marca || 'Freightliner',
                    tipo_tracto: r.tracto || 'Cascadia',
                    km_actual: Number(r.km_actual) || 0,
                    km_mtto_anterior: Number(r.km_ant) || 0,
                    fecha_realizado: r.fecha_realizado || '',
                    proximo_mtto_km: Number(r.proximo_mtto) || 0,
                    km_restantes: Number(r.km_restantes) || 0,
                    estatus: r.estatus || 'VIGENTE',
                    estatusLabel: r.estatus === 'VENCIDO' ? 'Vencido' : (String(r.estatus || '').includes('PROX') ? 'Próximo' : 'Vigente'),
                    ubicacion: r.ubicacion || 'PATIO APODACA',
                    ultima_actualizacion: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString()
                }));
            }
        } catch (e) {
            console.warn('[PostgreSQL Read Preventivos Error]:', e.message);
        }
    }
    return null;
}

async function guardarPreventivosSnapshot(lista) {
    if (!Array.isArray(lista) || lista.length === 0) return false;
    if (isPostgresAvailable && pool) {
        try {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                for (const p of lista) {
                    if (!p || !p.unidad) continue;
                    await client.query(`
                        INSERT INTO taller_preventivos
                        (unidad, division, marca, tracto, km_actual, km_ant, fecha_realizado, proximo_mtto, km_restantes, estatus, ubicacion, updated_at)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CURRENT_TIMESTAMP)
                        ON CONFLICT (unidad) DO UPDATE SET
                            division = EXCLUDED.division,
                            marca = EXCLUDED.marca,
                            tracto = EXCLUDED.tracto,
                            km_actual = EXCLUDED.km_actual,
                            km_ant = EXCLUDED.km_ant,
                            fecha_realizado = EXCLUDED.fecha_realizado,
                            proximo_mtto = EXCLUDED.proximo_mtto,
                            km_restantes = EXCLUDED.km_restantes,
                            estatus = EXCLUDED.estatus,
                            ubicacion = EXCLUDED.ubicacion,
                            updated_at = CURRENT_TIMESTAMP;
                    `, [
                        String(p.unidad).trim(),
                        p.division || 'RL',
                        p.marca || 'Freightliner',
                        p.tipo_tracto || p.tracto || 'Cascadia',
                        Number(p.km_actual) || 0,
                        Number(p.km_mtto_anterior || p.km_ant) || 0,
                        String(p.fecha_realizado || ''),
                        Number(p.proximo_mtto_km || p.proximo_mtto) || 0,
                        Number(p.km_restantes) || 0,
                        String(p.estatus || 'VIGENTE').toUpperCase(),
                        String(p.ubicacion || 'PATIO APODACA')
                    ]);
                }
                await client.query('COMMIT');
                return true;
            } catch (err) {
                await client.query('ROLLBACK');
                console.error('[PostgreSQL Save Preventivos Error]:', err.message);
            } finally {
                client.release();
            }
        } catch (e) {}
    }
    return false;
}

module.exports = {
    pool,
    isPostgresAvailable: () => isPostgresAvailable,
    inicializarEsquemaPostgres,
    sembrarDatosInicialesSiVacio,
    sincronizarTodoHaciaDisco,
    // Taller
    obtenerUnidadesTaller,
    obtenerUnidadesArchivadasTaller,
    guardarUnidadesArchivadasTaller,
    eliminarUnidadArchivadaTaller,
    guardarUnidadesTaller,
    obtenerBitacorasTaller,
    guardarBitacorasTaller,
    aplicarDepuracionFantasmas20261224,
    obtenerRemolquesTaller,
    guardarRemolquesTaller,
    obtenerRescatesTaller,
    guardarRescatesTaller,
    guardarRescateTaller,
    eliminarRescateTaller,
    obtenerGastosSemanales,
    guardarGastoSemanal,
    eliminarGastoSemanal,
    obtenerPreventivosSnapshot,
    guardarPreventivosSnapshot,
    // Almacén
    obtenerAlmacenData,
    guardarAlmacenData,
    guardarArchivoUpload,
    obtenerArchivoUpload,
    // Diésel & Rendimientos
    obtenerRegistrosDiesel,
    guardarRegistroDiesel,
    obtenerOperadoresDiesel,
    guardarOperadorDiesel,
    obtenerAutorizacionesDiesel,
    guardarAutorizacionDiesel,
    obtenerPipasDiesel,
    guardarPipaDiesel,
    obtenerStatsDiesel
};
