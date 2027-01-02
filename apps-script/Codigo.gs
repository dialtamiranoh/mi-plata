/**
 * Mi plata: carga automática de gastos y API de la app (v2)
 * Lee en Gmail los comprobantes bancarios y los agrega a la hoja "Movimientos".
 * Solo AGREGA filas nuevas (por ID de correo). Nunca modifica ni borra lo existente.
 *
 * Detecta:
 *  - Compras con tarjeta de débito Banco de Chile            ("Cargo en Cuenta")
 *  - Compras con tarjeta de crédito Banco de Chile           ("Compra con Tarjeta de Crédito")
 *  - Giros en cajero                                          ("Giro con Tarjeta de Débito")
 *  - Transferencias realizadas                                ("Transferencia a Terceros", "Transferencias de Fondos a ...")
 *  - Transferencias recibidas (Banco de Chile, Itaú, Santander, MACH, Banco Falabella y similares)
 *  - Abonos a la Línea de Crédito                             ("Pago Línea de Crédito Banco Chile", "Comprobante de pago Línea de Crédito")
 *  - Pagos de créditos de consumo                             ("Comprobante Pago Credito Consumo")
 *  - Pagos de la tarjeta Visa                                 ("Comprobante Pago Tarjeta", "Pago de Tarjeta de Crédito Nacional")
 *  - Abonos a la CMR                                          ("Transferencias de Fondos a Tarjeta Cmr", "Pago de Comercios" vía Servipag)
 *  - Compras con CMR en falabella.com ("Recibimos el pago de tu ...") y vía Mercado Pago ("Pago aprobado en ...")
 *
 * Uso: ejecuta una vez instalar(). Corre sola cada minuto. probar() muestra lo que cargaría sin escribir.
 *
 * Los datos personales NO están aquí:
 *  - Config.gs solo define SPREADSHEET_ID (GitHub Actions lo arma desde el secret SPREADSHEET_ID).
 *  - Todo lo demás (nombre de la pareja, medios de pago, arriendo, internet, reglas propias) se lee
 *    de la hoja "Config" de la planilla: se edita ahí, sin tocar el código.
 */

const HOJA = 'Movimientos';
const TZ = 'America/Santiago';
const MINUTOS_TRIGGER = 1;

// ---------- remitentes ----------
// Avisos de lo que haces tú (compras, pagos, transferencias realizadas). Revisados en tu Gmail.
const REMITENTES_PROPIOS = [
  'enviodigital@bancochile.cl',              // compras débito/crédito, giros
  'serviciodetransferencias@bancochile.cl',  // transferencias, pagos de Línea, Visa, créditos, CMR
  'serviciotransferencias@bancochile.cl',    // "Pago de Comercios" (Servipag, botón de pago)
  'notificaciones@cl.bancofalabella.com',    // Banco Falabella / CMR
];
// Compras con CMR avisadas por terceros
const REMITENTES_CMR = ['notificaciones@mail.falabella.com', 'info@mercadopago.com'];
// Avisos de transferencias que te hacen. Los primeros los has recibido; los dominios cubren otros bancos chilenos.
const REMITENTES_RECIBIDAS = [
  'itaupersonas@itau.cl', 'transferencias@itau.cl', 'mensajeria@santander.cl', 'noreply@somosmach.com',
  'notificaciones@cl.bancofalabella.com', 'bancochile.cl', 'itau.cl', 'santander.cl', 'somosmach.com',
  'bancoestado.cl', 'bci.cl', 'scotiabank.cl', 'bancosecurity.cl', 'security.cl', 'bice.cl', 'tenpo.cl',
  'coopeuch.cl', 'bancoripley.cl', 'bancointernacional.cl', 'bancofalabella.cl', 'bancofalabella.com',
  'mercadopago.com', 'mercadopago.cl', 'tapp.cl', 'global66.com', 'prexcard.cl', 'bancoconsorcio.cl', 'hsbc.cl',
];
const FRASES_RECIBIDA = /ha instru[ií]do una transferencia|realiz[oó] una transferencia a (?:tu|su) cuenta|transferencia (?:de fondos )?a (?:tu|su) cuenta|recibir una transferencia|recibiste una transferencia|has recibido una transferencia|transferencia (?:de fondos )?recibida|te (?:ha )?transf[ei]ri(?:do|ó|o)|te envi[oó] dinero|abono en (?:tu|su) cuenta/i;

const deLista = l => 'from:(' + l.join(' OR ') + ')';
const Q_BANCO = deLista(REMITENTES_PROPIOS) + ' -subject:Cartola -subject:"Estado de Cuenta"';
const Q_CMR = deLista(REMITENTES_CMR) + ' (subject:"Recibimos el pago" OR subject:"Pago aprobado")';
const Q_RECIBIDAS = '-from:me ' + deLista(REMITENTES_RECIBIDAS) + ' (transferencia OR transferido OR abono OR recibiste)';

const MESES = {enero:1, febrero:2, marzo:3, abril:4, mayo:5, junio:6, julio:7, agosto:8,
               septiembre:9, setiembre:9, octubre:10, noviembre:11, diciembre:12};

// [patrón, categoría]: gana la primera que calce (texto sin tildes y en mayúsculas)
// El orden importa: Delivery va antes que Transporte porque "UBER EATS" contiene "UBER".
// Respaldo: solo se usan si la hoja Config no tiene reglas.
const REGLAS_GENERALES = [
  [/ENTEL/, 'Teléfono'],
  [/ANTHROPIC|CLAUDE|APPLE|GOOGLE|CONSENSUS|NETFLIX|SPOTIFY/, 'Suscripcion'],
  [/FARMEX|FARMACIA|CRUZ VERDE|SALCOBRAND|AHUMADA/, 'Farmacia'],
  [/CLINICA|SALUD UC|INTEGRAMEDICA|DENTAL/, 'Salud'],
  [/AGROCOM|EXPRESS MERCED|FRESH MARKET|LIDER|JUMBO|UNIMARC|SANTA ISABEL|TOTTUS|ACUENTA|VEGA|FRUTA|PALTA/, 'Alimentacion'],
  [/UBER ?EATS|RAPPI|PEDIDOS ?YA|DIDI ?FOOD|JUSTO/, 'Delivery'],
  [/CABIFY|UBER|DIDI|\bMETRO\b|\bBIP\b|ESTACIONAMIENTO/, 'Transporte'],
  [/TESORERIA/, 'CAE'],
  // Gasto discrecional conocido (comida fuera, compras, panoramas). Lo que no calce con NINGUNA regla queda 'Sin categoría' y te avisa.
  [/CAFE|COFFEE|STARBUCKS|JUAN VALDEZ|PANCAKE|PASTELERIA|PANADERIA|HELAD/, 'Discrecional'],
  [/ELR MERCED|EMPORIO LA ROSA|RESTO|RESTAURANT|GASTRONOM|KITCHEN|SUSHI|PIZZA|PAPA ?JOHNS|BURGER|MCDONALD|KFC|PERGOLA|BAR |PUB /, 'Restaurant'],
  [/ENEL|CHILECTRA|AGUAS ANDINAS|ESVAL|METROGAS|ABASTIBLE|LIPIGAS/, 'Servicios Basicos'],
  [/MERCADOLI|MERCADO LIBRE|FALABELLA\.COM|PARIS|RIPLEY|FALABELLA|GAP |H ?& ?M|ZARA|SODIMAC|EASY|IKEA|AMAZON|ALIEXPRESS|SHEIN/, 'Discrecional'],
  [/CINE|CINEPLEX|CINEMARK|COMEDY|TEATRO|TICKET|PUNTOTICKET|PASSLINE/, 'Discrecional'],
  [/COPEC|SHELL|PETROBRAS|ARAMCO|OXXO|OK MARKET|SUPERZOO|PETCO|TESSA|ROSALINDA|MKM/, 'Discrecional'],
];

// Gastos que ninguna regla reconoce quedan con esta categoría y te llega un correo.
const SIN_CATEGORIA = 'Sin categoría';
const AVISAR_POR_CORREO = true;
const urlPlanilla = () => 'https://docs.google.com/spreadsheets/d/' + SPREADSHEET_ID + '/edit';
// Las reglas se editan en la hoja Config; las del código son solo respaldo si esa hoja no tiene reglas.
const reglas = () => config().reglas.length ? config().reglas : REGLAS_GENERALES;
const nombreParejaUp = () => sinTildes(config().pareja).toUpperCase();
const esArriendo = m => m !== '' && m >= config().arriendo[0] && m <= config().arriendo[1];

// Hoja "Config" de la planilla: pares clave | valor y, bajo la fila "Patrón", las reglas propias (patrón | categoría).
// Se lee una vez por ejecución.
const HOJA_CONFIG = 'Config';
let _cfg = null;
function config() {
  if (_cfg) return _cfg;
  const h = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA_CONFIG);
  const kv = {}, reglasPropias = [];
  let enReglas = false;
  (h ? h.getRange('A1:B100').getValues() : []).forEach(r => {
    const a = String(r[0]).trim(), b = r[1];
    if (!a) return;
    if (/^patr[oó]n$/i.test(a)) { enReglas = true; return; }
    if (!enReglas) { kv[a] = b; return; }
    if (String(b).trim()) { try { reglasPropias.push([new RegExp(a), String(b).trim()]); } catch (e) { Logger.log('Regla inválida en Config: ' + a); } }
  });
  const feriados = h ? h.getRange('F2:F60').getValues().map(r => r[0]).filter(v => v instanceof Date).map(d => fmtD(d)) : [];
  // Categorías fijas: las filas de Resumen Mes (A8:A24, sin "Sin categoría") más las que no tienen presupuesto
  const rm = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName('Resumen Mes');
  const fijas = (rm ? rm.getRange('A8:A24').getValues().map(r => String(r[0]).trim()) : [])
    .filter(c => c && c !== SIN_CATEGORIA).concat(FIJAS_SIN_PRESUPUESTO);
  const baseActual = fijas;
  // Categorías propias (columnas H:J): nombre | presupuesto mensual | tipo (Gasto del mes o Cuota o deuda)
  const propias = [];
  (h && h.getMaxColumns() >= 10 ? h.getRange('H2:J60').getValues() : []).forEach(r => {
    const nom = String(r[0]).trim();
    if (nom && baseActual.indexOf(nom) < 0 && !propias.some(x => x.nombre === nom))
      propias.push({ nombre: nom, plan: Math.max(0, Number(r[1]) || 0), tipo: /cuota|deuda/i.test(String(r[2])) ? 'cuota' : 'gasto' });
  });
  // Deudas en cuotas (columnas L:Q): nombre | cuota | cuotas pendientes | al (fecha) | patrón del pago | saldo después de las cuotas
  const enCuotas = [];
  (h && h.getMaxColumns() >= 16 ? h.getRange(2, 12, 9, Math.min(6, h.getMaxColumns() - 11)).getValues() : []).forEach(r => {
    const nom = String(r[0]).trim(); if (!nom || !(r[3] instanceof Date)) return;
    let re = null; try { re = new RegExp(String(r[4] || nom), 'i'); } catch (e) { re = new RegExp(nom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
    enCuotas.push({ nombre: nom, cuota: Number(r[1]) || 0, pendientes: Number(r[2]) || 0, al: r[3], re, resto: Number(r[5]) || 0 });
  });
  _cfg = {
    feriados, propias, fijas, enCuotas,
    pareja: String(kv.nombre_pareja || 'Pareja').trim(),
    medios: String(kv.medios || 'Debito, Transferencia, Efectivo, Ingreso').split(',').map(x => x.trim()).filter(Boolean),
    arriendo: [Number(kv.arriendo_min) || Infinity, Number(kv.arriendo_max) || -Infinity],
    internet: Number(kv.internet) || -1,
    reglas: reglasPropias,
    pago: { cmr: Number(kv.pago_cmr_dia) || 15, visa: Number(kv.pago_visa_dia) || 7, linea: Number(kv.pago_linea_dia) || 5 },
    alertas: !/^no/i.test(String(kv.alertas || 'si')),
    avisoDiario: !/^no/i.test(String(kv.aviso_diario || 'si')), avisoHora: Math.min(23, Math.max(0, Number(kv.aviso_diario_hora) || 8)),
    resumenSemanal: !/^no/i.test(String(kv.resumen_semanal || 'si')), resumenDia: String(kv.resumen_semanal_dia || 'domingo').toLowerCase(),
    resumenHora: Math.min(23, Math.max(0, Number(kv.resumen_semanal_hora) || 20)),
  };
  return _cfg;
}

// Correo a ti mismo (llega como notificación de Gmail en el iPhone).
function avisarSinCategoria(filas) {
  const sc = filas.filter(f => f[6] === SIN_CATEGORIA);
  if (!sc.length || !AVISAR_POR_CORREO) return;
  const yo = Session.getEffectiveUser().getEmail();
  const lineas = sc.map(f => '- ' + Utilities.formatDate(f[0], TZ, 'dd/MM') + '  ' + f[3] + '  $' + Number(f[4] || 0).toLocaleString('es-CL'));
  MailApp.sendEmail(yo,
    'Plan financiero: ' + sc.length + (sc.length === 1 ? ' gasto sin categoría' : ' gastos sin categoría'),
    'El script no supo clasificar:\n\n' + lineas.join('\n') +
    '\n\nAsígnales categoría en la hoja Movimientos (filas en naranjo):\n' + urlPlanilla() +
    '\n\nMientras tanto cuentan contra tu bolsa del mes.');
}

// ---------- instalación ----------
function instalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('cargar').timeBased().everyMinutes(MINUTOS_TRIGGER).create();
  PropertiesService.getScriptProperties().deleteProperty('desde');
  cargarDesde(Math.floor(Date.now() / 1000) - 10 * 86400, false);   // primera pasada: últimos 10 días
}

function probar() { cargarDesde(Math.floor(Date.now() / 1000) - 5 * 86400, true); }

// Corre cada minuto. Solo abre la planilla si hay correos nuevos.
function cargar() {
  try { registrarHistorial(false); } catch (e) { Logger.log('Historial: ' + e); }
  try { asegurarTriggers(false); } catch (e) { Logger.log('Triggers: ' + e); }
  const props = PropertiesService.getScriptProperties();
  // Una sola vez: los movimientos antiguos tienen el link web de Gmail, que en el iPhone no abre el correo.
  // repararLinks les pone el link a la app Mail (con el Message-ID del correo).
  if (props.getProperty('links_mail') !== '1') {
    const lk = LockService.getScriptLock();
    if (lk.tryLock(20000)) { try { repararLinks(); props.setProperty('links_mail', '1'); } catch (e) { Logger.log('Links: ' + e); } finally { lk.releaseLock(); } }
  }
  if (props.getProperty('horas_ok') !== '1') {
    const lk2 = LockService.getScriptLock();
    if (lk2.tryLock(20000)) { try { completarHoras(); props.setProperty('horas_ok', '1'); } catch (e) { Logger.log('Horas: ' + e); } finally { lk2.releaseLock(); } }
  }
  const desde = Number(props.getProperty('desde')) || Math.floor(Date.now() / 1000) - 2 * 86400;
  cargarDesde(desde, false);
}

function cargarDesde(desde, soloMostrar) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    const ahora = Math.floor(Date.now() / 1000);
    const margen = desde - 900;   // 15 min de traslape: Gmail a veces indexa tarde
    const hilos = GmailApp.search(Q_BANCO + ' after:' + margen, 0, 100)
      .concat(GmailApp.search(Q_CMR + ' after:' + margen, 0, 50))
      .concat(GmailApp.search(Q_RECIBIDAS + ' after:' + margen, 0, 50));
    if (!hilos.length) { if (!soloMostrar) guardarDesde(ahora); return; }

    const hoja = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA);
    const ult = hoja.getLastRow();
    // La columna I guarda un link al correo; el ID se saca de la fórmula (o del valor, en filas antiguas).
    const ids = new Set();
    if (ult > 1) {
      const rango = hoja.getRange(2, 9, ult - 1, 2), fs = rango.getFormulas(), vs = rango.getValues();
      fs.forEach((r, i) => { ids.add(idDeCelda(r[0], vs[i][0])); if (vs[i][1]) ids.add(String(vs[i][1])); });
    }

    const filas = [];
    hilos.forEach(h => h.getMessages().forEach(m => {
      const id = m.getId();
      if (ids.has(id) || m.getDate().getTime() / 1000 < margen) return;
      const x = interpretar(m);
      if (!x) return;
      x.hilo = h.getId(); x.msgId = messageIdDe(m);
      if (!x.hora) x.hora = horaDelCorreo(m.getDate(), x.f);   // algunos correos no traen la hora: se usa la de llegada
      ids.add(id);
      filas.push(armarFila(x, id));
    }));

    filas.sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])));
    if (soloMostrar) { filas.forEach(f => Logger.log(f.join(' | '))); Logger.log(filas.length + ' filas nuevas'); return; }
    if (filas.length) { try { adelantarFijos(filas); } catch (e) { Logger.log('Adelantar: ' + e); } }
    const saldo = filas.length ? conciliarAjuste(filas) : false;
    if (filas.length) hoja.getRange(hoja.getLastRow() + 1, 1, filas.length, 10).setValues(filas);
    if (saldo) saldar('Transferencia del ' + Utilities.formatDate(saldo, TZ, 'dd/MM'));
    avisarSinCategoria(filas);
    if (filas.length) { try { vigilar(filas); } catch (e) { Logger.log('Vigilar: ' + e); } }
    guardarDesde(ahora);
  } finally {
    lock.releaseLock();
  }
}

function guardarDesde(t) { PropertiesService.getScriptProperties().setProperty('desde', String(t)); }

// ---------- lectura de cada comprobante ----------
function interpretar(m) {
  const asunto = m.getSubject() || '';
  const de = (m.getFrom() || '').toLowerCase();
  const cuerpo = (m.getPlainBody() || '').replace(/\|/g, ' ').replace(/\*(?![\d*])/g, ' ').replace(/\s+/g, ' ');
  let r;

  // 1. Compras débito / crédito Banco de Chile (pesos)
  r = cuerpo.match(/compra por \$\s?([\d.]+) con (?:Tarjeta de Cr\S+ \*+(\d+)|cargo a Cuenta \*+\d+) en (.+?) el (\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})/);
  if (r) return {f: fecha(r[6], r[5], r[4]), hora: r[7], desc: r[3].trim(), monto: num(r[1]),
                 medio: r[2] ? 'Visa ' + r[2] : 'Debito', tipo: 'Compra'};
  // 1b. Compras en dólares con la Visa: quedan con monto vacío para revisar
  r = cuerpo.match(/compra por (?:US\$|USD|U\$S)\s?([\d.,]+) con Tarjeta de Cr\S+ \*+(\d+) en (.+?) el (\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})/);
  if (r) return {f: fecha(r[6], r[5], r[4]), hora: r[7], desc: r[3].trim(), monto: '', medio: 'Visa ' + r[2],
                 tipo: 'Compra', notaExtra: 'Compra en USD ' + r[1] + ': revisar monto en pesos'};

  // 2. Giro
  r = cuerpo.match(/giro en Cajero por \$\s?([\d.]+).*? el (\d{2})\/(\d{2})\/(\d{4}) (\d{2}:\d{2})/);
  if (r) return {f: fecha(r[4], r[3], r[2]), hora: r[5], desc: 'Giro cajero', monto: num(r[1]), medio: 'Debito', tipo: 'Giro'};

  // 3. Transferencia realizada desde Mi Banco
  if (/bancochile/.test(de) && /^Transferencia a Terceros/i.test(asunto)) {
    const n = cuerpo.match(/Nombre y Apellido\s+(.+?)\s+Rut\b/);
    const a = cuerpo.match(/Monto\s+\$\s?([\d.]+)/);
    const f = fechaTexto(cuerpo);
    if (a && f) return {f: f.f, hora: f.hora, desc: 'Transferencia a ' + (n ? n[1].trim() : '(sin nombre)'),
                        monto: num(a[1]), medio: 'Transferencia', tipo: 'Transferencia'};
    return fallido(m, 'Transferencia realizada');
  }

  // 4. "Transferencias de Fondos a X" (pago a empresa: Tarjeta Cmr, Fintoc, Ventipay...)
  r = asunto.match(/^Transferencias de Fondos a (.+)$/i);
  if (r) {
    const a = cuerpo.match(/Monto\s+\$\s?([\d.]+)/), f = cuerpo.match(/Fecha\s+(\d{2})\/(\d{2})\/(\d{4})/);
    const dest = r[1].trim(), esCmr = /cmr/i.test(dest);
    if (a && f) return {f: fecha(f[3], f[2], f[1]), hora: '', desc: esCmr ? 'Abono Tarjeta CMR' : 'Transferencia a ' + dest,
                        monto: num(a[1]), medio: 'Transferencia', tipo: esCmr ? 'Pago' : 'Transferencia'};
    return fallido(m, 'Transferencia a ' + dest);
  }

  // 5. Abono a la Línea de Crédito (dos formatos)
  if (/L[ií]nea de Cr[eé]dito/i.test(asunto) && /pago/i.test(asunto)) {
    const a = cuerpo.match(/Monto Pagado\s+\$\s?([\d.]+)/) || cuerpo.match(/Monto\s+\$\s?([\d.]+)/);
    const f1 = cuerpo.match(/Fecha\s+(\d{2})\/(\d{2})\/(\d{4})/), f2 = fechaTexto(cuerpo);
    const f = f1 ? {f: fecha(f1[3], f1[2], f1[1]), hora: ''} : f2;
    if (a && f) return {f: f.f, hora: f.hora, desc: 'Abono Linea de Credito', monto: num(a[1]), medio: 'Transferencia', tipo: 'Pago'};
    return fallido(m, 'Abono Linea de Credito');
  }

  // 6. Pago de crédito de consumo
  if (/Pago Credito Consumo/i.test(asunto)) {
    const a = cuerpo.match(/Monto Pagado\s+\$\s?([\d.]+)/), f = cuerpo.match(/Fecha\s+(\d{2})\/(\d{2})\/(\d{4})/);
    const c = cuerpo.match(/N° Cuota\s+(\d+)/);
    if (a && f) return {f: fecha(f[3], f[2], f[1]), hora: '', desc: 'Cuota credito consumo' + (c ? ' ' + c[1] : ''),
                        monto: num(a[1]), medio: 'Debito', tipo: 'Pago'};
    return fallido(m, 'Cuota credito consumo');
  }

  // 7. Pago de la Visa (tres formatos)
  if (/^Comprobante Pago Tarjeta/i.test(asunto) || /Pago de Tarjeta de Cr[eé]dito/i.test(asunto)) {
    const a = cuerpo.match(/Monto Pagado Pesos\s+\$\s?([\d.]+)/) || cuerpo.match(/Monto Pagado\s+\$\s?([\d.]+)/) || cuerpo.match(/Monto\s+\$\s?([\d.]+)/);
    const f1 = cuerpo.match(/Fecha\s+(\d{2})\/(\d{2})\/(\d{4})/), h1 = cuerpo.match(/Hora\s+(\d{2}:\d{2})/), f2 = fechaTexto(cuerpo);
    const f = f1 ? {f: fecha(f1[3], f1[2], f1[1]), hora: h1 ? h1[1] : ''} : f2;
    const intl = /Internacional/i.test(asunto);
    if (a && f) return {f: f.f, hora: f.hora, desc: 'Pago Visa Platinum' + (intl ? ' (USD)' : ''), monto: num(a[1]), medio: 'Debito', tipo: 'Pago'};
    return fallido(m, 'Pago Visa Platinum');
  }

  // 8. Pago de Comercios (Servipag, botón de pago): si es la CMR es abono a la CMR
  if (/Pago de Comercios/i.test(asunto)) {
    const d = cuerpo.match(/Descripci[oó]n Precio Cantidad Monto (.+?) \$/);
    const com = cuerpo.match(/Comercio\s+(.+?)\s+Detalle/);
    const a = cuerpo.match(/Monto total\s+\$\s?([\d.]+)/);
    const f = fechaTexto(cuerpo);
    const desc = (d ? d[1] : (com ? com[1] : 'Pago de comercio')).trim();
    const esCmr = /CMR/i.test(desc);
    if (a && f) return {f: f.f, hora: f.hora, desc: esCmr ? 'Abono Tarjeta CMR (Servipag)' : 'Pago ' + desc,
                        monto: num(a[1]), medio: 'Debito', tipo: esCmr ? 'Pago' : 'Compra'};
    return fallido(m, 'Pago de comercio');
  }

  // 9. Pago automático de la Visa (PAC): el monto viene solo en el PDF adjunto
  if (/^Centinela$/i.test(asunto)) return fallido(m, 'Pago automatico Visa (PAC)', 'REVISAR: monto en el PDF adjunto');

  // 10. Compras con CMR avisadas por falabella.com o Mercado Pago
  if (/falabella\.com|mercadopago/.test(de)) { r = cmrCompra(m, asunto, cuerpo, de); if (r) return r; }

  // 11. Transferencias recibidas (aviso del banco de quien te transfiere)
  if (/bancochile/.test(de) && /has realizado|usted ha efectuado/i.test(cuerpo)) return null;   // salida propia
  if (FRASES_RECIBIDA.test(cuerpo)) {
    const n = cuerpo.match(/cliente\s+(.+?)\s*,?\s+(?:ha instru|realiz)/i) || cuerpo.match(/recibi(?:r|ste) una transferencia de (.+?)(?: sin costo|[.,]|\s+por\b)/i)
           || cuerpo.match(/que\s+(.+?)\s+(?:ha efectuado|te (?:ha )?transfiri)/i) || cuerpo.match(/(?:Nombre (?:de )?origen|Remitente|Origen)\s*:?\s+(.+?)\s+(?:Rut|RUT|Banco|Monto)/);
    const a = cuerpo.match(/Monto(?: transferido| transferencia)?:?\s*\$\s?([\d.]+)/i);
    const f = cuerpo.match(/(\d{2})[-\/](\d{2})[-\/](\d{4})/);
    const h = cuerpo.match(/(?:Hora\s*|\d{4}\s*-?\s*)(\d{2}:\d{2})(?::\d{2})?/);
    const nombre = n ? titulo(n[1]) : '(remitente sin nombre)';
    if (a && f) return {f: fecha(f[3], f[2], f[1]), hora: h ? h[1] : '', desc: 'Transferencia de ' + nombre,
                        monto: num(a[1]), medio: 'Transferencia recibida', tipo: 'Ingreso'};
    return fallido(m, 'Transferencia recibida');
  }
  return null;
}

// Compras con CMR que sí llegan por correo:
//  a) falabella.com: "Recibimos el pago de tu <producto>": "Total$ X Pagaste con tarjeta CMR ****NNNN $Y ..."
//  b) Mercado Pago: "Pago aprobado en <comercio>": "Pagaste $ X Banco Falabella Crédito **** NNNN 1 cuota de $ X"
// Las compras con CMR en tienda física no generan correo.
function cmrCompra(m, asunto, cuerpo, de) {
  let r;
  if (/falabella\.com/.test(de) && /^Recibimos el pago de tu/i.test(asunto)) {
    r = cuerpo.match(/Pagaste con tarjeta CMR \*+\s?(\d+)\s*\$\s?([\d.]+)/i);
    if (!r) return null;                                  // pagado con otro medio: no es CMR
    const tot = cuerpo.match(/Total\s*\$\s?([\d.]+)/i);
    const prod = asunto.replace(/^Recibimos el pago de tu\s*/i, '').trim();
    const monto = num(r[2]);
    const extra = tot && num(tot[1]) > monto ? 'Total $' + tot[1] + ': el resto se pago con puntos u otro medio' : '';
    return Object.assign(fechaCorreo(m), {desc: 'Falabella.com: ' + prod, monto: monto, medio: 'CMR ' + r[1],
                                          tipo: 'Compra', notaExtra: extra});
  }
  if (/mercadopago/.test(de) && /^Pago aprobado en/i.test(asunto)) {
    r = cuerpo.match(/Pagaste \$\s?([\d.]+) Banco Falabella Cr\S*(?: \*+\s?(\d+))?(?: (\d+) cuotas? de \$\s?([\d.]+))?/i);
    if (!r) return null;                                  // pagado con tarjeta del Banco de Chile: ya llega su alerta
    const comercio = asunto.replace(/^Pago aprobado en\s*/i, '').trim();
    const cuotas = r[3] && Number(r[3]) > 1 ? r[3] + ' cuotas de $' + r[4] : '';
    return Object.assign(fechaCorreo(m), {desc: comercio + ' (Mercado Pago)', monto: num(r[1]),
                                          medio: 'CMR' + (r[2] ? ' ' + r[2] : ''), tipo: 'Compra', notaExtra: cuotas});
  }
  return null;
}

function fechaCorreo(m) {
  const d = m.getDate();
  return {f: fecha(Utilities.formatDate(d, TZ, 'yyyy'), Utilities.formatDate(d, TZ, 'MM'), Utilities.formatDate(d, TZ, 'dd')),
          hora: Utilities.formatDate(d, TZ, 'HH:mm')};
}

// "miércoles 23 de diciembre de 2026 14:56" o "miércoles 09 de septiembre 2026 23:13"
function fechaTexto(t) {
  const f = t.match(/(\d{1,2}) de ([a-záéíóú]+)(?: de)? (\d{4})[:\s]+(\d{2}:\d{2})/i);
  if (!f || !MESES[sinTildes(f[2]).toLowerCase()]) return null;
  return {f: fecha(f[3], MESES[sinTildes(f[2]).toLowerCase()], f[1]), hora: f[4]};
}

function fallido(m, desc, notaTxt) {
  return Object.assign(fechaCorreo(m), {desc: desc, monto: '', medio: '', tipo: 'Fallido',
                                        notaExtra: notaTxt || 'REVISAR: no se pudo leer el monto'});
}

// ---------- fila, categoría y nota ----------
// Link al correo. Con Message-ID abre ese correo exacto en la app Mail de Apple (iPhone y Mac);
// sin él, cae al enlace web de Gmail. El ID de Gmail queda aparte en la columna J para no duplicar filas.
function linkCorreo(id, hilo, msgId) {
  // Google Sheets solo deja tocar links https: el link va a esta misma app web (URL en Widget!B40), que abre Mail.
  if (msgId) return '=HYPERLINK(Widget!$B$40&"?m=' + encodeURIComponent(String(msgId).replace(/^<|>$/g, '')) +
    '&g=' + id + '&t=' + (hilo || id) + '&u=' + encodeURIComponent(Session.getEffectiveUser().getEmail()) + '","Abrir correo")';
  const dec = h => BigInt('0x' + h).toString();
  return '=HYPERLINK("https://mail.google.com/mail/?authuser=' + Session.getEffectiveUser().getEmail() +
    '#all/thread-f:' + dec(hilo || id) + '%7Cmsg-f:' + dec(id) + '","Abrir correo")';
}

function messageIdDe(m) { try { return m.getHeader('Message-ID') || ''; } catch (e) { return ''; } }

// Ejecútalo UNA vez: deja en cada fila el link a la app Mail y el ID de Gmail en la columna J.
function repararLinks() {
  const hoja = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA);
  const n = hoja.getLastRow() - 1; if (n < 1) return;
  hoja.getRange(1, 10).setValue('ID correo');
  const rango = hoja.getRange(2, 9, n, 2), fs = rango.getFormulas(), vs = rango.getValues();
  const out = fs.map((r, i) => {
    const id = vs[i][1] ? String(vs[i][1]) : idDeCelda(r[0], vs[i][0]);
    if (!/^[0-9a-f]{12,}$/.test(id)) return [r[0] || vs[i][0], vs[i][1]];
    let link = linkCorreo(id);
    try { const m = GmailApp.getMessageById(id); link = linkCorreo(id, m.getThread().getId(), messageIdDe(m)); } catch (e) {}
    return [link, id];
  });
  rango.setValues(out);
  hoja.hideColumns(10);
  Logger.log(n + ' links rehechos');
}

function idDeCelda(formula, valor) {
  const f = String(formula);
  const dec = f.match(/msg-f:(\d+)/);
  if (dec) return BigInt(dec[1]).toString(16);
  const hex = f.match(/#all\/([0-9a-f]{12,})/);
  if (hex) return hex[1];
  return String(valor);
}

// Hora de llegada del correo, si llegó el mismo día del movimiento (si no, se deja vacía)
function horaDelCorreo(d, f) {
  return d && f && Utilities.formatDate(d, TZ, 'yyyy-MM-dd') === Utilities.formatDate(new Date(f), TZ, 'yyyy-MM-dd') ? Utilities.formatDate(d, TZ, 'HH:mm') : '';
}
// Una sola vez: completa la hora de los movimientos que no la tienen, con la hora de llegada de su correo
function completarHoras() {
  const hoja = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA), n = hoja.getLastRow() - 1;
  if (n < 1) return 0;
  const v = hoja.getRange(2, 1, n, 10).getValues(); let k = 0;
  v.forEach((r, i) => {
    if (r[1] !== '' && r[1] !== null) return;
    const id = String(r[9] || ''); if (!/^[0-9a-f]{12,}$/.test(id)) return;
    try { const h = horaDelCorreo(GmailApp.getMessageById(id).getDate(), r[0]); if (h) { hoja.getRange(i + 2, 2).setValue(h); k++; } } catch (e) {}
  });
  return k;
}

function armarFila(x, id) {
  const cat = categorizar(x);
  const ciclo = cicloDe(x.f);   // el ciclo empieza el día que llega el sueldo
  return [x.f, x.hora, ciclo, x.desc, x.monto, x.medio, cat, nota(x, cat), linkCorreo(id, x.hilo, x.msgId), id];
}

function categorizar(x) {
  if (x.tipo === 'Ingreso') return 'Ingreso';
  if (x.tipo === 'Giro') return 'Efectivo';
  if (x.tipo === 'Pago') return 'Deuda';
  const d = sinTildes(x.desc).toUpperCase();
  if (x.tipo === 'Fallido') return /VISA|LINEA|CONSUMO|CMR/.test(d) ? 'Deuda' : 'Discrecional';
  if (d.indexOf(nombreParejaUp()) >= 0) {
    if (esArriendo(x.monto)) return 'Vivienda';
    if (x.monto === config().internet) return 'Servicios Basicos';
    if (x.monto !== '' && x.monto <= 1000) return 'Discrecional';
    return SIN_CATEGORIA;   // ajuste de cuentas o luz: lo reconoce conciliarAjuste o se asigna a mano
  }
  for (const [p, c] of reglas()) if (p.test(d)) return c;
  return SIN_CATEGORIA;   // ninguna regla calzó: queda para asignar a mano
}

function nota(x, cat) {
  if (x.notaExtra) return x.notaExtra;
  const d = sinTildes(x.desc).toUpperCase();
  if (x.tipo === 'Ingreso' && d.indexOf(nombreParejaUp()) >= 0) return 'De ' + config().pareja;
  if (d.indexOf(nombreParejaUp()) >= 0) {
    if (esArriendo(x.monto)) return 'Arriendo';
    if (x.monto === config().internet) return 'Internet';
    if (cat === SIN_CATEGORIA) return 'Ajuste o luz: revisar';
  }
  if (/FINTOC|VENTIPAY|FLOID|KHIPU|ETPAY/.test(d)) return 'Pago via pasarela: revisar a que corresponde';
  if (cat === SIN_CATEGORIA) return 'Asignar categoría a mano';
  if (cat === 'Discrecional' && x.monto > 50000) return 'Monto alto: revisar';
  return '';
}

function fecha(a, m, d) { return new Date(Number(a), Number(m) - 1, Number(d)); }
function num(s) { return Number(String(s).replace(/\./g, '')); }
function sinTildes(s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function titulo(s) { return String(s).trim().toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()); }


// ================= WIDGET PARA SCRIPTABLE (iPhone) =================
// 1) Ejecuta crearClave() una vez: anota en el registro la URL completa que va en Scriptable.
// 2) Implementar > Nueva implementación > Aplicación web. Ejecutar como: Yo. Quién tiene acceso: Cualquier usuario.
// Sin la clave correcta la URL no entrega nada.
function crearClave() {
  const props = PropertiesService.getScriptProperties();
  let k = props.getProperty('clave_widget');
  if (!k) { k = Utilities.getUuid().replace(/-/g, ''); props.setProperty('clave_widget', k); }
  Logger.log('Después de implementar, tu URL para Scriptable es:\nURL_DE_LA_IMPLEMENTACION?k=' + k);
}

// Página puente: un solo botón que abre el correo en la app Mail si es iPhone o iPad, o en Gmail web si es computador.
// (Apps Script no deja abrir apps ni otras páginas sin un toque del usuario, por eso queda un botón.)
function urlGmail(g, t) {
  if (!/^[0-9a-f]{12,}$/.test(g || '')) return '';
  const dec = h => BigInt('0x' + h).toString();
  return 'https://mail.google.com/mail/?authuser=' + Session.getEffectiveUser().getEmail() +
    '#all/thread-f:' + dec(/^[0-9a-f]{12,}$/.test(t || '') ? t : g) + '%7Cmsg-f:' + dec(g);
}

function abrirEnMail(id, g, t) {
  const limpio = String(id).replace(/[^\w.@+\-=$]/g, '');
  const mail = 'message:%3C' + encodeURIComponent(limpio).replace(/%40/g, '@') + '%3E';
  const gmail = urlGmail(g, t) || 'https://mail.google.com/';
  const html = '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<style>body{font:17px -apple-system,Segoe UI,sans-serif;text-align:center;padding:48px 20px}' +
    'a.b{display:inline-block;padding:16px 32px;background:#007AFF;color:#fff;border-radius:14px;text-decoration:none;font-weight:600;font-size:19px}' +
    'a.o{display:inline-block;margin-top:28px;color:#6C6C70;font-size:15px}</style></head><body>' +
    '<p>Correo del banco</p><a class="b" id="b" target="_top"></a><br><a class="o" id="o" target="_top"></a>' +
    '<script>var ios=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);' +
    'var M=' + JSON.stringify(mail) + ',G=' + JSON.stringify(gmail) + ';' +
    'var b=document.getElementById("b"),o=document.getElementById("o");' +
    'b.href=ios?M:G;b.textContent=ios?"Abrir en Mail":"Abrir en Gmail";' +
    'o.href=ios?G:M;o.textContent=ios?"o abrir en Gmail":"o abrir en Mail (Mac)";' +
    'try{window.top.location.href=ios?M:G}catch(e){}</script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle('Abrir correo').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ================= API PARA LA APP WEB (GitHub Pages) =================
// GET  ?k=CLAVE            -> resumen (hoja Widget + gastos sin categoría)
// POST {k, accion, ...}    -> agregar | categorizar | saldos   (cuerpo JSON enviado como texto)
// Categorías con lógica en el código: no se renombran desde la app (el resto sí, de verdad, en toda la planilla)
const CON_LOGICA = ['Vivienda', 'Servicios Basicos', 'Deuda', 'Ajuste compartido', 'Efectivo', 'Ingreso', 'Discrecional'];
// Fijas que no tienen fila en Resumen Mes
const FIJAS_SIN_PRESUPUESTO = ['Ingreso'];
// Todas las categorías: las fijas (filas de Resumen Mes) más las propias de la hoja Config
function categorias() { return (config().fijas || []).concat((config().propias || []).map(x => x.nombre)); }
const esFija = c => (config().fijas || []).indexOf(c) >= 0;
const esCuotaPropia = c => (config().propias || []).some(x => x.nombre === c && x.tipo === 'cuota');
// Cuotas, ahorro y pagos a deudas no son gasto de vida (Deuda, Ingreso y las propias de tipo cuota, como Educacion o CAE)
function noVida(c) { return NO_VIDA.indexOf(c) >= 0 || esCuotaPropia(c); }
// Categorías que no se comparten ni cuentan como compra
const esNoCompra = c => ['Deuda', 'Ingreso', 'Ajuste compartido'].indexOf(c) >= 0 || esCuotaPropia(c);
// Las categorías propias entran al presupuesto como las del Calendario: un gasto del mes se reparte parejo (día 0),
// una cuota cae el día 1 del ciclo. El presupuesto de un gasto del mes sale de Discrecional (lo descuenta Resumen Mes).
function agregarPropias(cal) {
  (config().propias || []).forEach(x => { cal[x.nombre] = { dia: x.tipo === 'cuota' ? 1 : 0, plan: x.plan }; });
  return cal;
}

// Categorías propias para la app, con su fila en Config y si el presupuesto viene de una fórmula
function propiasParaApp() {
  const h = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA_CONFIG);
  if (!h || h.getMaxColumns() < 10) return [];
  const r = h.getRange('H2:J60'), v = r.getValues(), f = r.getFormulas(), out = [];
  v.forEach((x, i) => { const nom = String(x[0]).trim(); if (nom && !esFija(nom))
    out.push({ nombre: nom, plan: Math.round(Number(x[1]) || 0), tipo: /cuota|deuda/i.test(String(x[2])) ? 'cuota' : 'gasto', formula: !!f[i][1] }); });
  return out;
}

// Tope de gasto de vida (Resumen Mes B34 = gastos de vida del plan), lo asignado a categorías (B35) y lo que queda (B36).
// Pagar la deuda es la prioridad: los presupuestos de las categorías no pueden pasar el tope.
function presupuestoVida(ss) {
  const v = ss.getSheetByName('Resumen Mes').getRange('B34:B36').getValues();
  return { tope: Math.round(Number(v[0][0]) || 0), asignado: Math.round(Number(v[1][0]) || 0), sin_asignar: Math.round(Number(v[2][0]) || 0) };
}
// Revisa que subir un presupuesto en "delta" no pase el tope
function cabeEnTope(ss, delta) {
  if (delta <= 0) return null;
  const p = presupuestoVida(ss);
  return delta > p.sin_asignar ? 'No cabe en el plan: quedan ' + plata(Math.max(0, p.sin_asignar)) + ' sin asignar del tope de ' + plata(p.tope) +
    '. Baja primero el presupuesto de otra categoría.' : null;
}
// Categorías fijas cuyo presupuesto no se edita: Deuda lo calcula el plan
const PRESUPUESTO_FIJO = ['Deuda'];

// Edita una categoría. Las propias: nombre, presupuesto y tipo. Las fijas sin lógica en el código: solo el nombre
// (su presupuesto viene de Resumen Mes). Renombrar es de verdad: cambia en toda la planilla (movimientos, Resumen Mes,
// Calendario, reglas de Config, bolsas compartidas y fórmulas que la nombran entre comillas) y el nombre anterior desaparece.
function editarCategoria(b) {
  const viejo = String(b.nombre || '').trim(), nuevo = String(b.nuevo || viejo).replace(/\s+/g, ' ').trim();
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), h = ss.getSheetByName(HOJA_CONFIG);
  const fija = esFija(viejo);
  const filas = h.getMaxColumns() >= 10 ? h.getRange('H2:H60').getValues() : [], i = filas.findIndex(r => String(r[0]).trim() === viejo);
  if (!viejo || viejo === SIN_CATEGORIA || (!fija && i < 0)) return { error: 'categoría desconocida' };
  if (fija && nuevo !== viejo && CON_LOGICA.indexOf(viejo) >= 0) return { error: viejo + ' tiene lógica en el sistema y no se renombra' };
  if (nuevo.length < 2 || nuevo.length > 30) return { error: 'el nombre debe tener entre 2 y 30 letras' };
  if (/[=+@"-]/.test(nuevo.charAt(0)) || /"/.test(nuevo)) return { error: 'nombre inválido' };
  if (CON_LOGICA.indexOf(nuevo) >= 0 || (nuevo !== viejo && categorias().concat([SIN_CATEGORIA]).some(c => c !== viejo && sinTildes(c).toLowerCase() === sinTildes(nuevo).toLowerCase())))
    return { error: 'esa categoría ya existe' };
  const hayPlan = b.plan !== undefined && b.plan !== null && b.plan !== '', plan = Math.round(Number(b.plan));
  if (hayPlan && (!(plan >= 0) || plan > 5000000)) return { error: 'presupuesto inválido' };
  if (!fija) {
    // Lo que suma al tope es el presupuesto de las de tipo Gasto del mes
    const fila = i + 2, act = h.getRange(fila, 9, 1, 2).getValues()[0];
    const antes = /cuota|deuda/i.test(String(act[1])) ? 0 : Number(act[0]) || 0;
    const tipoN = b.tipo ? (b.tipo === 'cuota' ? 'cuota' : 'gasto') : (/cuota|deuda/i.test(String(act[1])) ? 'cuota' : 'gasto');
    const despues = tipoN === 'cuota' ? 0 : (hayPlan ? plan : Number(act[0]) || 0);
    const no = cabeEnTope(ss, despues - antes); if (no) return { error: no };
    if (hayPlan) h.getRange(fila, 9).setValue(plan);
    if (b.tipo) h.getRange(fila, 10).setValue(tipoN === 'cuota' ? 'Cuota o deuda' : 'Gasto del mes');
  } else if (hayPlan) {
    // Fijas: el presupuesto es la columna C de su fila en Resumen Mes (queda como monto fijo, ya no como fórmula)
    if (PRESUPUESTO_FIJO.indexOf(viejo) >= 0 || FIJAS_SIN_PRESUPUESTO.indexOf(viejo) >= 0) return { error: 'el presupuesto de ' + viejo + ' lo calcula el plan' };
    const rm = ss.getSheetByName('Resumen Mes'), k = rm.getRange('A8:A24').getValues().findIndex(r => String(r[0]).trim() === viejo);
    if (k < 0) return { error: 'categoría desconocida' };
    const antes = Number(rm.getRange(k + 8, 3).getValue()) || 0;
    const no = cabeEnTope(ss, plan - antes); if (no) return { error: no };
    rm.getRange(k + 8, 3).setValue(plan);
  }
  let movidos = 0;
  if (nuevo !== viejo) {
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      if (!fija) h.getRange(i + 2, 8).setValue(nuevo);
      const cambiar = (hoja, a1) => { const sh = ss.getSheetByName(hoja); if (!sh || sh.getLastRow() < 2) return 0;
        return sh.getRange(a1).createTextFinder(viejo).matchCase(true).matchEntireCell(true).replaceAllWith(nuevo); };
      movidos = cambiar(HOJA, 'G2:G');
      cambiar('Resumen Mes', 'A8:A24'); cambiar('Calendario', 'A2:A19'); cambiar(HOJA_CONFIG, 'B2:B100'); cambiar(HOJA_COMP, 'H2:H');
      ss.createTextFinder('"' + viejo + '"').matchCase(true).matchFormulaText(true).replaceAllWith('"' + nuevo + '"');
    } finally { lock.releaseLock(); }
  }
  _cfg = null;
  const mv = ss.getSheetByName(HOJA);
  mv.getRange(2, 7, Math.max(1, mv.getMaxRows() - 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([SIN_CATEGORIA].concat(categorias()), true).setAllowInvalid(true).build());
  return { ok: true, categoria: nuevo, movidos };
}

// Crea una categoría propia desde la app, con su presupuesto mensual y su tipo
function nuevaCategoria(b) {
  const nom = String(b.nombre || '').replace(/\s+/g, ' ').trim(), plan = Math.round(Number(b.plan) || 0), tipo = b.tipo === 'cuota' ? 'Cuota o deuda' : 'Gasto del mes';
  if (nom.length < 2 || nom.length > 30) return { error: 'el nombre debe tener entre 2 y 30 letras' };
  if (/[=+@-]/.test(nom.charAt(0))) return { error: 'nombre inválido' };
  if (!(plan >= 0) || plan > 5000000) return { error: 'presupuesto inválido' };
  if (categorias().concat([SIN_CATEGORIA]).some(c => sinTildes(c).toLowerCase() === sinTildes(nom).toLowerCase())) return { error: 'esa categoría ya existe' };
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), h = ss.getSheetByName(HOJA_CONFIG);
  if (tipo === 'Gasto del mes') { const no = cabeEnTope(ss, plan); if (no) return { error: no }; }
  if (h.getMaxColumns() < 10) h.insertColumnsAfter(h.getMaxColumns(), 10 - h.getMaxColumns());
  h.getRange('H1:J1').setValues([['CATEGORÍAS PROPIAS', 'Presupuesto mensual', 'Tipo']]).setFontWeight('bold');
  const col = h.getRange('H2:H60').getValues(), i = col.findIndex(r => !String(r[0]).trim());
  if (i < 0) return { error: 'no caben más categorías propias' };
  h.getRange(i + 2, 8, 1, 3).setValues([[nom, plan, tipo]]);
  _cfg = null;
  const mov = ss.getSheetByName(HOJA);
  mov.getRange(2, 7, Math.max(1, mov.getMaxRows() - 1), 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([SIN_CATEGORIA].concat(categorias()), true).setAllowInvalid(true).build());
  return { ok: true, categoria: nom, plan, tipo };
}

function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function claveOk(k) { const c = PropertiesService.getScriptProperties().getProperty('clave_widget'); return !!c && k === c; }

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.m) return abrirEnMail(p.m, p.g, p.t);
  if (!claveOk(p.k)) return json({ error: 'sin acceso' });
  return json(resumen());
}

function resumen() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), d = {};
  ss.getSheetByName('Widget').getRange('A2:B60').getValues().forEach(r => { if (r[0]) d[r[0]] = r[1] instanceof Date ? r[1].toISOString() : r[1]; });
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1, pend = [];
  if (n > 0) hoja.getRange(2, 1, n, 7).getValues().forEach((r, i) => {
    if (r[6] === SIN_CATEGORIA) pend.push({ fila: i + 2, fecha: Utilities.formatDate(new Date(r[0]), TZ, 'dd/MM'), desc: String(r[3]), monto: Number(r[4]) || 0 });
  });
  d.sin_categoria_lista = pend.slice(-30).reverse();
  Object.assign(d, listaMovimientos(ss));
  Object.assign(d, planVsReal(ss));
  Object.assign(d, resumenCompartidos(ss));
  d.categorias = categorias(); d.medios = config().medios;
  d.propias = propiasParaApp();
  const planFija = {}; ss.getSheetByName('Resumen Mes').getRange('A8:C24').getValues().forEach(r => { planFija[String(r[0]).trim()] = Math.round(Number(r[2]) || 0); });
  d.cats_fijas = (config().fijas || []).map(c => ({ nombre: c, editable: CON_LOGICA.indexOf(c) < 0,
    plan: planFija[c] !== undefined ? planFija[c] : null, plan_editable: planFija[c] !== undefined && PRESUPUESTO_FIJO.indexOf(c) < 0 }));
  d.presupuesto = presupuestoVida(ss);
  d.url_planilla = urlPlanilla();   // la app lo usa para el botón "Abrir planilla" (no queda en el repo público)
  d.generado = Utilities.formatDate(new Date(), TZ, 'dd/MM HH:mm');
  return d;
}

// ================= PLAN DE SALIDA DE DEUDAS: plan vs real vs proyección =================
const TC_USD = 950;          // tipo de cambio para la Visa internacional (el mismo del Plan 2027)
const NO_VIDA = ['Deuda', 'Ingreso'];   // no son gastos de vida (además de las propias de tipo cuota)
const MESES_C = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesKey = d => d.getFullYear() * 12 + d.getMonth();
const etiqueta = k => MESES_C[k % 12] + ' ' + String(Math.floor(k / 12)).slice(2);
const nombreMes = k => MESES_L[k % 12] + ' ' + Math.floor(k / 12);

function widgetVals(ss) { const d = {}; ss.getSheetByName('Widget').getRange('A2:B60').getValues().forEach(r => { if (r[0]) d[r[0]] = r[1]; }); return d; }

// Deuda real hoy, por producto, según la hoja Widget (lo anotado + compras − pagos que llegan por correo)
function deudaReal(w) {
  const cmr = Number(w.cmr_por_pagar) || 0, visa = (Number(w.visa_nac_por_pagar) || 0) + Math.round((Number(w.visa_int_por_pagar_usd) || 0) * TC_USD);
  const linea = Number(w.linea_por_pagar) || 0;
  return { cmr, visa, linea, total: cmr + visa + linea };
}

// Una foto diaria de la deuda en la hoja Historial (la llama cargar(); escribe como mucho una vez al día)
function registrarHistorial(force) {
  const props = PropertiesService.getScriptProperties(), hoy = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
  if (!force && props.getProperty('historial_dia') === hoy) return;
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let h = ss.getSheetByName('Historial');
  if (!h) { h = ss.insertSheet('Historial'); h.appendRow(['Fecha', 'Deuda total', 'CMR', 'Visa', 'Línea', 'Plata propia']); h.setFrozenRows(1); }
  const w = widgetVals(ss), d = deudaReal(w), f = new Date(), dia = new Date(f.getFullYear(), f.getMonth(), f.getDate());
  const last = h.getLastRow();
  const fila = [dia, d.total, d.cmr, d.visa, d.linea, Number(w.plata_propia) || 0];
  if (last > 1 && Utilities.formatDate(new Date(h.getRange(last, 1).getValue()), TZ, 'yyyy-MM-dd') === hoy) h.getRange(last, 1, 1, 6).setValues([fila]);
  else h.appendRow(fila);
  props.setProperty('historial_dia', hoy);
}

// Simula la avalancha del Plan 2027 mes a mes: CMR primero, luego Visa (con mínimo), luego Línea (interés siempre).
// Si lo disponible no alcanza, la diferencia sale de la Línea (deuda nueva).
function simular(ini, k0, vida, P) {
  let sg = ini.cmr, sh = ini.visa, sl = ini.linea; const out = [];
  for (let k = k0; k < k0 + 72; k++) {
    const disp = P.sueldo - vida - (P.cuotas[k] || 0);
    const intc = sg * P.rc, intv = sh * P.rv, intl = sl * P.rl, vmin = Math.round((sh + intv) * P.vm);
    const resto = disp - intl - vmin;
    const payC = Math.min(sg + intc, Math.max(resto, 0));
    const payV = vmin + Math.min(sh + intv - vmin, Math.max(resto - payC, 0));
    const payL = Math.min(sl + intl, intl + Math.max(resto - payC - (payV - vmin), 0));
    sg = sg + intc - payC; sh = sh + intv - payV; sl = sl + intl - payL;
    const falta = disp - payC - payV - payL; if (falta < 0) sl -= falta;
    const total = Math.max(0, Math.round(sg + sh + sl));
    out.push({ k, deuda: total });
    if (total <= 0) break;
  }
  return out;
}

// Gasto de vida acumulado del ciclo, día a día: presupuesto (los fijos en su día del Calendario, lo variable parejo),
// real hasta hoy y proyección al cierre (fijos pendientes en su día, variable al ritmo actual).
function curvaDelGasto(cal, realDia, realCat, N, hoy, varReal, varProy) {
  const planDia = Array(N).fill(0), proyDia = Array(N).fill(0);
  Object.keys(cal).forEach(c => {
    if (noVida(c) || !cal[c].plan) return;
    const { dia, plan } = cal[c];
    if (dia > 0) {
      planDia[Math.min(N, dia) - 1] += plan;
      const pend = Math.max(0, plan - (realCat[c] || 0));                // fijo que aún no se paga
      if (pend && hoy < N) proyDia[Math.min(N, Math.max(dia, hoy + 1)) - 1] += pend;
    } else for (let i = 0; i < N; i++) planDia[i] += plan / N;
  });
  const ritmo = hoy < N ? Math.max(0, varProy - varReal) / (N - hoy) : 0;
  for (let i = hoy; i < N; i++) proyDia[i] += ritmo;
  const acum = a => { let t = 0; return a.map(v => Math.round(t += v)); };
  const plan = acum(planDia), realAc = acum(realDia), proyAc = acum(proyDia);
  const realHoy = realAc[hoy - 1];
  return {
    titulo: 'Gasto de vida acumulado vs presupuesto', labels: Array.from({ length: N }, (_, i) => String(i + 1)),
    plan, real: realAc.map((v, i) => (i < hoy ? v : null)),
    proy: hoy < N ? proyAc.map((v, i) => (i < hoy - 1 ? null : realHoy + v)) : null,
    hoy, dias: N, plan_total: plan[N - 1], plan_hoy: plan[hoy - 1], real_hoy: realHoy,
    proy_fin: hoy < N ? realHoy + proyAc[N - 1] : realHoy,
  };
}

// Gasto de vida acumulado mes a mes, desde el primer ciclo con datos completos hasta el fin del plan de deudas.
// Presupuesto: el del mes (Calendario) cada mes. Real: meses cerrados + lo que va del actual.
// Si sigues así: el mes actual a su cierre proyectado y los siguientes al gasto de vida proyectado.
function curvaGastoPorMes(g, realMes, primerMov, kC, kPlanFin, vidaReal) {
  const inicioCiclo = k => diaSueldo(Math.floor(k / 12), k % 12 - 1);   // el día del sueldo del mes anterior
  let k0 = kC;
  if (primerMov) for (let k = kC - 1; k >= kC - 24; k--) { if (primerMov <= new Date(inicioCiclo(k).getTime() + 2 * 86400000)) k0 = k; else break; }
  const kFin = Math.max(kPlanFin, kC + 1), labels = ['inicio'], plan = [0], real = [0], proy = [null];
  let p = 0, r = 0, y = null;
  for (let k = k0; k <= kFin; k++) {
    p += g.plan_total; labels.push(etiqueta(k)); plan.push(Math.round(p));
    if (k < kC) { r += realMes[k] || 0; real.push(Math.round(r)); proy.push(null); }
    else if (k === kC) {
      proy[proy.length - 1] = Math.round(r);                             // une la proyección con lo real
      y = r + g.proy_fin; r += g.real_hoy; real.push(Math.round(r)); proy.push(Math.round(y));
    } else { y += vidaReal; real.push(null); proy.push(Math.round(y)); }
  }
  const iC = kC - k0 + 1;
  return {
    titulo: 'Gasto de vida acumulado por mes vs presupuesto', labels, plan, real, proy,
    desde: etiqueta(k0), hasta: etiqueta(kFin), meses: kFin - k0 + 1,
    plan_hoy: Math.round(plan[iC - 1] + g.plan_hoy), real_hoy: real[iC], plan_fin: plan[plan.length - 1], proy_fin: proy[proy.length - 1],
  };
}

// ================= CONTROL DIARIO Y PAGOS DEL PLAN =================
// Límite de hoy: lo que queda del presupuesto variable del mes (categorías con día 0 en Calendario),
// repartido en los días que faltan, contando hoy. Lo gastado hoy no baja el límite de hoy, sí el de mañana.
// Si te pasas, la diferencia se compensa con un ingreso extra de hoy o gastando menos los días que quedan:
// (categoría Ingreso) se descuenta del exceso; los ingresos extra de días anteriores suman al presupuesto que queda.
function controlDiario(varDia, varPlan, N, hoy, cats, ingDia) {
  ingDia = ingDia || [];
  const suma = (a, b, e) => a.slice(b, e).reduce((x, v) => x + (v || 0), 0);
  const hastaAyer = suma(varDia, 0, hoy - 1), hoyG = varDia[hoy - 1] || 0, ingAntes = suma(ingDia, 0, hoy - 1), ingHoy = ingDia[hoy - 1] || 0;
  const base = varPlan + ingAntes - hastaAyer, diasRest = N - hoy + 1, limite = Math.max(0, Math.round(base / diasRest));
  const disponible = Math.round(limite - hoyG + ingHoy);
  const manana = diasRest > 1 ? Math.max(0, Math.round((base - hoyG + ingHoy) / (diasRest - 1))) : 0;
  return {
    limite_hoy: limite, gastado_hoy: Math.round(hoyG), ingreso_hoy: Math.round(ingHoy), disponible_hoy: disponible,
    compensar_hoy: Math.max(0, -disponible), limite_manana: manana,
    dias_restantes: diasRest, var_plan: Math.round(varPlan + ingAntes + ingHoy), var_gastado: Math.round(hastaAyer + hoyG), var_queda: Math.round(base - hoyG + ingHoy),
    cats_excedidas: cats.filter(c => c.plan > 0 && c.gastado > c.plan && !noVida(c.cat))
      .map(c => ({ cat: c.cat, gastado: c.gastado, plan: c.plan, exceso: c.gastado - c.plan })).sort((a, b) => b.exceso - a.exceso),
  };
}

// Pagos a deudas que pide el plan en el ciclo (Widget: abono_cmr, abono_visa, abono_linea) contra lo pagado según los correos.
// Vencimiento: día del mes del ciclo según la hoja Config (pago_cmr_dia, pago_visa_dia, pago_linea_dia).
function pagosDelPlan(pagos, w, ciclo, estados) {
  const cfg = config(), y = ciclo.getFullYear(), mo = ciclo.getMonth(), hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  estados = estados || {};
  // Un estado de cuenta vale para este ciclo si vence entre el día del sueldo que lo abre y 45 días después
  const ini = diaSueldo(y, mo - 1), fin = new Date(ini.getTime() + 45 * 86400000);
  const est = k => { const e = estados[k]; return e && e.vence >= ini && e.vence < fin ? e : null; };
  const eUsd = est('Visa USD');
  const defs = [
    { deuda: 'CMR', plan: Number(w.abono_cmr) || 0, dia: cfg.pago.cmr, est: est('CMR'), es: d => /CMR/i.test(d) },
    { deuda: 'Visa', plan: Number(w.abono_visa) || 0, dia: cfg.pago.visa, est: est('Visa'), es: d => /VISA/i.test(d) && !/USD/i.test(d) },
    { deuda: 'Línea de crédito', plan: Number(w.abono_linea) || 0, dia: cfg.pago.linea, est: null, es: d => /L[IÍ]NEA/i.test(sinTildes(d)) },
  ];
  // La Visa internacional se paga completa: lo facturado en dólares, convertido para comparar con el pago en pesos
  // El pago de Visa del plan cubre la nacional y la internacional juntas: lo internacional se descuenta de la nacional
  if (eUsd && eUsd.facturado > 0) defs[1].plan = Math.max(0, defs[1].plan - Math.round(eUsd.facturado * TC_USD));
  if (eUsd && eUsd.facturado > 0) defs.push({ deuda: 'Visa internacional', plan: Math.round(eUsd.facturado * TC_USD), dia: cfg.pago.visa, est: eUsd, usd: eUsd.facturado,
    es: d => /VISA/i.test(d) && /USD/i.test(d) });
  return defs.filter(x => x.plan > 0 || (x.est && x.est.minimo > 0)).map(x => {
    const minimo = x.est && !x.usd ? Math.round(x.est.minimo) : 0, pedir = Math.max(Math.round(x.plan), minimo);
    const pagado = Math.round(pagos.filter(p => x.es(p.desc)).reduce((a, p) => a + p.monto, 0));
    const vence = x.est ? x.est.vence : new Date(y, mo, Math.min(x.dia, new Date(y, mo + 1, 0).getDate())), dias = Math.round((vence - hoy) / 86400000);
    const tol = x.usd ? Math.max(1000, pedir * 0.1) : 1000;
    const estado = pagado >= pedir - tol ? 'pagado' : dias < 0 ? 'atrasado' : 'pendiente';
    return { deuda: x.deuda, plan: pedir, plan_original: Math.round(x.plan), minimo, bajo_minimo: minimo > Math.round(x.plan),
      facturado: x.est ? x.est.facturado : null, usd: x.usd || null, pagado, falta: Math.max(0, Math.round(pedir - pagado)),
      vence: Utilities.formatDate(vence, TZ, 'yyyy-MM-dd'), vence_txt: vence.getDate() + ' de ' + MESES_L[vence.getMonth()], dias, estado };
  });
}

// ================= ESTADOS DE CUENTA =================
// Lo que dice cada estado de cuenta (monto facturado, pago mínimo y fecha de pago), anotado desde la app.
const HOJA_ESTADOS = 'Estados de cuenta', DEUDAS_ESTADO = ['CMR', 'Visa', 'Visa USD'];
function hojaEstados(ss) {
  let h = ss.getSheetByName(HOJA_ESTADOS);
  if (!h) {
    h = ss.insertSheet(HOJA_ESTADOS);
    h.getRange(1, 1, 1, 5).setValues([['Deuda', 'Facturado', 'Pago mínimo', 'Pagar hasta', 'Anotado']]).setFontWeight('bold');
    h.getRange(2, 1, DEUDAS_ESTADO.length, 1).setValues(DEUDAS_ESTADO.map(d => [d]));
    h.getRange('D2:D4').setNumberFormat('dd/MM/yyyy'); h.getRange('E2:E4').setNumberFormat('dd/MM/yyyy HH:mm');
    h.setFrozenRows(1);
  }
  return h;
}
function leerEstados(ss) {
  const h = ss.getSheetByName(HOJA_ESTADOS), out = {}; if (!h) return out;
  h.getRange(2, 1, DEUDAS_ESTADO.length, 5).getValues().forEach(r => {
    if (DEUDAS_ESTADO.indexOf(r[0]) < 0 || !(r[3] instanceof Date)) return;
    out[r[0]] = { facturado: Number(r[1]) || 0, minimo: Number(r[2]) || 0, vence: new Date(r[3].getFullYear(), r[3].getMonth(), r[3].getDate()) };
  });
  return out;
}
function estadosParaApp(estados) {
  const o = {}; Object.keys(estados).forEach(k => { const e = estados[k]; o[k] = { facturado: e.facturado, minimo: e.minimo, vence: Utilities.formatDate(e.vence, TZ, 'yyyy-MM-dd') }; });
  return o;
}
function guardarEstado(b) {
  const i = DEUDAS_ESTADO.indexOf(b.deuda); if (i < 0) return { error: 'deuda desconocida' };
  const fac = Number(b.facturado), min = b.deuda === 'Visa USD' ? 0 : Number(b.minimo), m = String(b.vence || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!(fac >= 0) || !(min >= 0) || !m) return { error: 'faltan datos: monto facturado, pago mínimo y fecha de pago' };
  if (min > fac) return { error: 'el pago mínimo no puede ser mayor que lo facturado' };
  const vence = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  hojaEstados(ss).getRange(i + 2, 2, 1, 4).setValues([[fac, min, vence, new Date()]]);
  return { ok: true };
}

function planVsReal(ss) {
  const res = ss.getSheetByName('Resumen Mes'), ciclo = new Date(res.getRange('B2').getValue()), kC = mesKey(ciclo);
  const cats = res.getRange('A8:C24').getValues().filter(r => r[0])
    .map(r => ({ cat: String(r[0]), gastado: Math.round(Number(r[1]) || 0), plan: Math.round(Number(r[2]) || 0) }))
    .filter(c => c.gastado || c.plan);

  // Parámetros del Plan 2027
  const pl = ss.getSheetByName('Plan 2027'), b = pl.getRange('B4:B12').getValues().map(r => Number(r[0]) || 0);
  const P = { sueldo: b[0], vidaPlan: b[1], rc: b[5], rv: b[6], rl: b[7], vm: b[8], cuotas: {} };
  const planPath = [{ k: kC, deuda: Math.round(b[2] + b[3] + b[4]) }];
  pl.getRange('A15:K32').getValues().forEach(r => {
    if (!(r[0] instanceof Date)) return;
    const k = mesKey(r[0]); P.cuotas[k] = Number(r[10]) || 0;
    const j = Number(r[9]); if (planPath[planPath.length - 1].deuda > 0) planPath.push({ k, deuda: Math.max(0, Math.round(isFinite(j) ? j : 0)) });
  });
  const kPlanFin = (planPath.find(x => x.deuda <= 0) || planPath[planPath.length - 1]).k;
  // Saldo de cada tarjeta y la Línea según el plan, mes a mes (columnas G, H, I de Plan 2027)
  const planDeuda = { cmr: {}, visa: {}, linea: {} };
  pl.getRange('A15:I32').getValues().forEach(r => {
    if (!(r[0] instanceof Date)) return; const k = mesKey(r[0]);
    planDeuda.cmr[k] = Math.max(0, Math.round(Number(r[6]) || 0)); planDeuda.visa[k] = Math.max(0, Math.round(Number(r[7]) || 0)); planDeuda.linea[k] = Math.max(0, Math.round(Number(r[8]) || 0));
  });

  // Gasto de vida real de este ciclo, llevado a mes completo (los fijos tal cual, lo variable al ritmo actual)
  // El ciclo va desde el día del sueldo del mes anterior hasta el día antes del próximo sueldo
  const inicio = diaSueldo(ciclo.getFullYear(), ciclo.getMonth() - 1), N = Math.round((diaSueldo(ciclo.getFullYear(), ciclo.getMonth()) - inicio) / 86400000);
  const hoy = Math.min(N, Math.max(1, Math.floor((new Date() - inicio) / 86400000) + 1));
  const cal = {}; ss.getSheetByName('Calendario').getRange('A2:C18').getValues().forEach(r => { if (r[0]) cal[r[0]] = { dia: Number(r[1]) || 0, plan: Number(r[2]) || 0 }; });
  agregarPropias(cal);
  let fijoReal = 0, varReal = 0, fijoPlan = 0, varPlan = 0;
  Object.keys(cal).forEach(c => { if (noVida(c)) return; if (cal[c].dia > 0) fijoPlan += cal[c].plan; else varPlan += cal[c].plan; });
  const sueldoPlan = Number(ss.getSheetByName('Supuestos').getRange('B5').getValue()) || 0;
  const esSueldo = (desc, monto) => /sueldo|remuneraci|liquidaci/i.test(String(desc)) || (sueldoPlan > 0 && Number(monto) >= sueldoPlan * 0.8);
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1;
  const realDia = Array(N).fill(0), varDia = Array(N).fill(0), ingDia = Array(N).fill(0), realCat = {}, realMes = {}, pagos = [];
  const esVariable = c => c !== 'Ajuste compartido' && !((cal[c] || {}).dia > 0);
  let primerMov = null;
  const propGast = {}; (config().propias || []).forEach(x => propGast[x.nombre] = 0);
  if (n > 0) hoja.getRange(2, 1, n, 7).getValues().forEach(r => {
    if (!r[0]) return;
    const f = new Date(r[0]); if (!primerMov || f < primerMov) primerMov = f;
    if (r[6] === 'Deuda' && mesKey(new Date(r[2])) === kC) pagos.push({ desc: String(r[3]), monto: Number(r[4]) || 0, f });
    // Ingresos extra compensan el gasto del día. El sueldo no: ya está contado en el presupuesto del plan.
    if (r[6] === 'Ingreso' && mesKey(new Date(r[2])) === kC && !esSueldo(r[3], r[4]))
      ingDia[Math.min(N - 1, Math.max(0, Math.floor((f - inicio) / 86400000)))] += Number(r[4]) || 0;
    if (propGast[r[6]] !== undefined && mesKey(new Date(r[2])) === kC) propGast[r[6]] += Number(r[4]) || 0;
    if (noVida(r[6])) return;
    let m = Number(r[4]) || 0;
    if (r[6] === 'Ajuste compartido' && r[5] === 'Transferencia recibida') m = -m;   // lo que devuelve la pareja resta
    const kM = mesKey(new Date(r[2])); realMes[kM] = (realMes[kM] || 0) + m;
    if (kM !== kC) return;
    if ((cal[r[6]] || {}).dia > 0) fijoReal += m; else varReal += m;
    realCat[r[6]] = (realCat[r[6]] || 0) + m;
    const i = Math.min(N - 1, Math.max(0, Math.floor((new Date(r[0]) - inicio) / 86400000)));
    realDia[i] += m;
    if (esVariable(r[6])) varDia[i] += m;
  });
  // Las categorías propias se muestran como una más, con su presupuesto
  (config().propias || []).forEach(x => { if (propGast[x.nombre] || x.plan) cats.push({ cat: x.nombre, gastado: Math.round(propGast[x.nombre]), plan: Math.round(x.plan) }); });
  const control = controlDiario(varDia, varPlan, N, hoy, cats, ingDia);
  const estados = leerEstados(ss), pagosPlan = pagosDelPlan(pagos, widgetVals(ss), ciclo, estados);
  const varProy = hoy >= 10 ? varReal * N / hoy : varReal + varPlan * (N - hoy) / N;
  const vidaReal = Math.round(Math.max(fijoReal, fijoPlan) + varProy);
  const curvaGasto = curvaDelGasto(cal, realDia, realCat, N, hoy, varReal, varProy);
  const curvaGastoMeses = curvaGastoPorMes(curvaGasto, realMes, primerMov, kC, kPlanFin, vidaReal);

  // Deuda real: hoy + fotos del Historial
  const w = widgetVals(ss), dr = deudaReal(w), historial = [];
  const h = ss.getSheetByName('Historial');
  if (h && h.getLastRow() > 1) h.getRange(2, 1, h.getLastRow() - 1, 2).getValues().forEach(r => { if (r[0]) historial.push({ f: new Date(r[0]), deuda: Number(r[1]) || 0 }); });
  historial.push({ f: new Date(), deuda: dr.total });

  // Proyección desde la deuda real de hoy, con el gasto de vida real
  const proy = [{ k: kC, deuda: dr.total }].concat(simular(dr, kC + 1, vidaReal, P));
  const kProyFin = proy[proy.length - 1].deuda <= 0 ? proy[proy.length - 1].k : null;

  // Vista por mes: desde el ciclo actual hasta el término más lejano
  const kFin = Math.max(kPlanFin, kProyFin || kC + 24);
  const meses = []; for (let k = kC; k <= kFin; k++) meses.push(k);
  const byK = arr => { const m = {}; arr.forEach(x => m[x.k] = x.deuda); return m; };
  const pM = byK(planPath), yM = byK(proy), rM = {};
  historial.forEach(x => { rM[mesKey(x.f)] = x.deuda; });   // la última foto de cada mes
  const serie = (src, ks) => ks.map(k => (k in src ? src[k] : (k > Math.max.apply(null, Object.keys(src).map(Number)) ? 0 : null)));

  // Vista por año: diciembre de cada año (o el último mes disponible)
  const years = []; for (let y = Math.floor(kC / 12); y <= Math.floor(kFin / 12); y++) years.push(y);
  const finAnio = (src, y) => { const ks = Object.keys(src).map(Number).filter(k => Math.floor(k / 12) <= y); if (!ks.length) return null; const k = Math.min(y * 12 + 11, Math.max.apply(null, ks)); return Math.floor(k / 12) < y ? 0 : src[k]; };

  // Vista por día: el ciclo actual; el plan baja en línea recta del inicio al fin del mes
  const pIni = pM[kC], pFin = pM[kC + 1] != null && kC + 1 <= kPlanFin ? pM[kC] : pM[kC];
  const diaReal = Array(N).fill(null);
  historial.forEach(x => { if (mesKey(cicloDe(x.f)) !== kC) return; const i = Math.floor((x.f - inicio) / 86400000); if (i >= 0 && i < N) diaReal[i] = x.deuda; });

  const atraso = kProyFin == null ? null : kProyFin - kPlanFin;

  // Cada deuda por separado, mes a mes: plan y saldo real de hoy
  const serieK = (m, ks) => { const ult = Math.max.apply(null, Object.keys(m).map(Number).concat([kC])); return ks.map(k => (k in m ? m[k] : k > ult ? 0 : null)); };
  const realHoy = (v, ks) => ks.map(k => (k === kC ? v : null));
  const movs = n > 0 ? hoja.getRange(2, 1, n, 7).getValues() : [];
  const cuotasSerie = d => {
    const kRef = mesKey(cicloDe(d.al)), pagadas = movs.filter(r => r[0] && new Date(r[0]) > d.al && (r[6] === 'Deuda' || r[6] === d.nombre || esCuotaPropia(r[6])) && d.re.test(String(r[3]))).length;
    // Saldo = cuotas que faltan por la cuota, más lo que queda después de esas cuotas (columna Q)
    return { plan: meses.map(k => Math.max(0, d.pendientes - Math.max(0, k - kRef)) * d.cuota + d.resto), real: realHoy(Math.max(0, d.pendientes - pagadas) * d.cuota + d.resto, meses) };
  };
  let porDeuda = [];
  try {
    porDeuda = [
    { nombre: 'Línea de Crédito', color: '#0A84FF', plan: serieK(planDeuda.linea, meses), real: realHoy(dr.linea, meses) },
    { nombre: 'TC CMR', color: '#30A14E', plan: serieK(planDeuda.cmr, meses), real: realHoy(dr.cmr, meses) },
    { nombre: 'TC Banco de Chile', color: '#FF9F0A', plan: serieK(planDeuda.visa, meses), real: realHoy(dr.visa, meses) }
  ].concat((config().enCuotas || []).map((d, i) => Object.assign({ nombre: d.nombre, color: ['#AF52DE', '#FF375F', '#8E8E93'][i % 3] }, cuotasSerie(d))));
  } catch (e) { Logger.log('Por deuda: ' + e); }
  return {
    plan_categorias: cats, ciclo_nombre: MESES_L[kC % 12], curva_gasto: curvaGasto, curva_gasto_meses: curvaGastoMeses,
    control, pagos_plan: pagosPlan, estados: estadosParaApp(estados),
    meta: { fin_plan: nombreMes(kPlanFin), fin_proy: kProyFin == null ? 'más de 6 años' : nombreMes(kProyFin), atraso_meses: atraso,
      vida_plan: Math.round(P.vidaPlan), vida_real: vidaReal, deuda_hoy: dr.total, deuda_plan_hoy: pM[kC] },
    curvas: {
      dia: { titulo: 'Este mes, día a día', labels: Array.from({ length: N }, (_, i) => String(i + 1)), plan: Array(N).fill(pIni), real: diaReal, proy: null },
      mes: { titulo: 'Mes a mes', labels: meses.map(etiqueta), plan: serie(pM, meses), real: meses.map(k => (k in rM ? rM[k] : null)), proy: serie(yM, meses) },
      deudas: { titulo: 'Cada deuda, mes a mes', labels: meses.map(etiqueta), series: porDeuda },
      anio: { titulo: 'Año a año (deuda a fin de año)', labels: years.map(String), plan: years.map(y => finAnio(pM, y)),
        real: years.map(y => (y === Math.floor(kC / 12) ? dr.total : null)), proy: years.map(y => finAnio(yM, y)) }
    }
  };
}

// ================= CUENTAS COMPARTIDAS CON LA PAREJA =================
// Dos bolsas: "Pagué yo" (mis gastos compartidos: ella me debe su parte) y "Pagó ella" (sus gastos: yo le debo mi parte).
// Lo que le transfiero = lo que le debo − lo que me debe. Al transferir, "Saldar" cierra las bolsas.
const HOJA_COMP = 'Compartidos';
const COLS_COMP = ['ID', 'Fecha', 'Pagó', 'Descripción', 'Monto total', '% de la otra persona', 'Monto que se debe', 'Categoría', 'ID movimiento', 'Estado', 'Saldado el', 'Monto a dividir'];

function hojaComp(ss) {
  let h = ss.getSheetByName(HOJA_COMP);
  if (!h) {
    h = ss.insertSheet(HOJA_COMP); h.appendRow(COLS_COMP); h.setFrozenRows(1);
    h.getRange('B:B').setNumberFormat('dd/mm/yyyy'); h.getRange('E:E').setNumberFormat('$#,##0'); h.getRange('G:G').setNumberFormat('$#,##0');
    h.getRange('K:K').setNumberFormat('dd/mm/yyyy');
  }
  if (h.getLastColumn() < 12) { h.getRange(1, 12).setValue('Monto a dividir'); h.getRange('L:L').setNumberFormat('$#,##0'); }
  return h;
}

function leerComp(ss) {
  const h = hojaComp(ss), n = h.getLastRow() - 1;
  if (n < 1) return [];
  return h.getRange(2, 1, n, 12).getValues().map((r, i) => ({ fila: i + 2, id: String(r[0]), fecha: r[1], pago: String(r[2]), desc: String(r[3]), base: Number(r[11]) || Number(r[4]) || 0,
    total: Number(r[4]) || 0, pct: Number(r[5]) || 0, debe: Number(r[6]) || 0, cat: String(r[7]), mov: String(r[8]), estado: String(r[9]) }));
}

function resumenCompartidos(ss) {
  const comp = leerComp(ss), pend = comp.filter(c => c.estado === 'Pendiente');
  const yo = pend.filter(c => c.pago === 'Yo'), ella = pend.filter(c => c.pago !== 'Yo');
  const meDebe = yo.reduce((a, c) => a + c.debe, 0), leDebo = ella.reduce((a, c) => a + c.debe, 0);
  const fmt = c => ({ id: c.id, fecha: Utilities.formatDate(new Date(c.fecha), TZ, 'dd/MM'), iso: Utilities.formatDate(new Date(c.fecha), TZ, 'yyyy-MM-dd'), fila: c.fila, desc: c.desc, total: Math.round(c.total), base: Math.round(c.base), debe: Math.round(c.debe), pct: c.pct });
  const marcados = {}; comp.forEach(c => { if (c.mov) marcados[c.mov] = c.estado === 'Excluido' ? '' : c.estado; });
  // mis movimientos recientes que se pueden marcar como compartidos
  const recientes = [], limite = new Date(Date.now() - 45 * 86400000);
  movimientosConId(ss).forEach(m => {
    if (!m.id || !(m.f >= limite) || esNoCompra(m.cat) || esMovDePareja(m)) return;
    recientes.push({ mov: m.id, fecha: Utilities.formatDate(m.f, TZ, 'dd/MM'), t: m.f.getTime(), desc: m.desc, monto: Math.round(m.monto), medio: m.medio, cat: m.cat, estado: marcados[m.id] || '' });
  });
  recientes.sort((a, b) => b.t - a.t);
  const tot = arr => Math.round(arr.reduce((a, c) => a + c.total, 0));
  return { pareja: config().pareja, comp_yo: yo.map(fmt), comp_ella: ella.map(fmt), comp_me_debe: Math.round(meDebe), comp_le_debo: Math.round(leDebo),
    comp_total_yo: tot(yo), comp_total_ella: tot(ella),
    comp_transferir: Math.round(leDebo - meDebe), comp_recientes: recientes.slice(0, 40) };
}

// Movimientos con su ID de correo (columna J o, en filas antiguas, sacado del link de la columna I).
function movimientosConId(ss) {
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1;
  if (n < 1) return [];
  const rango = hoja.getRange(2, 1, n, 10), vs = rango.getValues(), fs = hoja.getRange(2, 9, n, 1).getFormulas();
  return vs.map((r, i) => {
    let id = String(r[9] || '');
    if (!id) { const x = idDeCelda(fs[i][0], ''); if (/^[0-9a-f]{12,}$/.test(x)) id = x; }
    return { fila: i + 2, f: new Date(r[0]), desc: String(r[3]), monto: Number(r[4]) || 0, medio: String(r[5]), cat: String(r[6]), nota: String(r[7] || ''), id, tieneJ: !!r[9] };
  });
}

// Transferencias con la pareja (ida o vuelta): son el ajuste, no un gasto que se divide.
function esMovDePareja(m) {
  return /^Transferencia/.test(m.medio) && sinTildes(m.desc).toUpperCase().indexOf(sinTildes(config().pareja).toUpperCase()) >= 0;
}

// Compartir es una marca del movimiento, no una categoría: se comparte desde la app (Registrar o detalle del movimiento).

// Si llega una transferencia a la pareja (o un depósito de ella) por el monto que calcula la app, es el ajuste de cuentas:
// la fila queda como "Ajuste compartido" y las bolsas se saldan solas.
const TOL_AJUSTE = 10;
function conciliarAjuste(filas) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const t = resumenCompartidos(ss).comp_transferir;
  if (!t) return false;
  const nombre = sinTildes(config().pareja).toUpperCase();
  for (const f of filas) {
    if (sinTildes(String(f[3])).toUpperCase().indexOf(nombre) < 0) continue;
    const monto = Number(f[4]) || 0, recibida = f[5] === 'Transferencia recibida';
    if ((t > 0 && !recibida && Math.abs(monto - t) <= TOL_AJUSTE) || (t < 0 && recibida && Math.abs(monto + t) <= TOL_AJUSTE)) {
      f[6] = 'Ajuste compartido';
      f[7] = recibida ? config().pareja + ' saldó las cuentas compartidas' : 'Saldo de cuentas compartidas: coincide con lo calculado';
      return f[0];
    }
  }
  return false;
}

function baseOk(v, total) { if (v == null || v === '') return total; const x = Math.round(Number(v)); return x > 0 && x <= total ? x : null; }
function pctOk(v) { const p = Number(v); return isFinite(p) && p > 0 && p <= 100 ? p : 50; }

function compartirMov(b) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), mov = String(b.mov || '');
  if (leerComp(ss).some(c => c.mov === mov && c.estado === 'Pendiente')) return { error: 'ya está marcado' };
  const m = movimientosConId(ss).find(x => x.id === mov); if (!mov || !m) return { error: 'no encontré ese movimiento' };
  if (!m.tieneJ) ss.getSheetByName(HOJA).getRange(m.fila, 10).setValue(mov);
  // base = la parte del gasto que se divide (ej. solo una parte del total); el monto total queda igual para la trazabilidad
  const pct = pctOk(b.pct), total = m.monto, base = baseOk(b.base, total);
  if (base === null) return { error: 'el monto a dividir debe ser entre $1 y el total' };
  hojaComp(ss).appendRow(['c-' + Date.now(), m.f, 'Yo', m.desc + (m.nota ? ', ' + m.nota : ''), total, pct, Math.round(base * pct / 100), m.cat, mov, 'Pendiente', '', base]);
  return { ok: true, debe: Math.round(base * pct / 100) };
}

function descompartir(b) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), c = leerComp(ss).find(x => (x.id === String(b.id) || (b.mov && x.mov === String(b.mov))) && x.estado === 'Pendiente');
  if (!c) return { error: 'no está pendiente' };
  if (c.mov) hojaComp(ss).getRange(c.fila, 10).setValue('Excluido');   // un gasto "Pareja" quitado a mano no vuelve a entrar
  else hojaComp(ss).deleteRow(c.fila);
  return { ok: true };
}

function gastoPareja(b) {
  const monto = Math.round(Number(b.monto)), desc = String(b.desc || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 100);
  if (!(monto > 0) || monto > 50000000) return { error: 'monto inválido' };
  if (!desc) return { error: 'falta la descripción' };
  const pct = pctOk(b.pct), cat = categorias().indexOf(b.categoria) >= 0 ? b.categoria : 'Discrecional';
  const f = new Date(), dia = new Date(f.getFullYear(), f.getMonth(), f.getDate());
  hojaComp(SpreadsheetApp.openById(SPREADSHEET_ID)).appendRow(['c-' + Date.now(), dia, config().pareja, desc, monto, pct, Math.round(monto * pct / 100), cat, '', 'Pendiente', '']);
  return { ok: true };
}

function saldar(motivo) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), h = hojaComp(ss), comp = leerComp(ss), hoy = new Date();
  let n = 0; comp.forEach(c => { if (c.estado === 'Pendiente') { h.getRange(c.fila, 10, 1, 2).setValues([['Saldado', hoy]]); n++; } });
  return { ok: true, saldados: n };
}

function doPost(e) {
  let b = {};
  try { b = JSON.parse(e.postData.contents); } catch (err) { return json({ error: 'cuerpo inválido' }); }
  if (!claveOk(b.k)) return json({ error: 'sin acceso' });
  const lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return json({ error: 'ocupado, intenta de nuevo' });
  try {
    if (b.accion === 'agregar') return json(agregarManual(b));
    if (b.accion === 'categorizar') return json(categorizarFila(b));
    if (b.accion === 'ciclo') return json(cambiarCiclo(b));
    if (b.accion === 'estado') return json(guardarEstado(b));
    if (b.accion === 'categoria') return json(nuevaCategoria(b));
    if (b.accion === 'editarCategoria') return json(editarCategoria(b));
    if (b.accion === 'saldos') return json(guardarSaldos(b));
    if (b.accion === 'compartir') return json(compartirMov(b));
    if (b.accion === 'descompartir') return json(descompartir(b));
    if (b.accion === 'gastoPareja') return json(gastoPareja(b));
    if (b.accion === 'saldar') return json(saldar('Manual (app)'));
    return json({ error: 'acción desconocida' });
  } finally { lock.releaseLock(); }
}

function agregarManual(b) {
  const monto = Math.round(Number(b.monto));
  const desc = String(b.desc || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 100);
  const medio = config().medios.indexOf(b.medio) >= 0 ? b.medio : 'Efectivo';
  if (!(monto > 0) || monto > 50000000) return { error: 'monto inválido' };
  if (!desc) return { error: 'falta la descripción' };
  const f = new Date();
  const x = { f: new Date(f.getFullYear(), f.getMonth(), f.getDate()), hora: '', desc, monto,
    medio: medio === 'Ingreso' ? 'Transferencia recibida' : medio, tipo: medio === 'Ingreso' ? 'Ingreso' : 'Compra' };
  let cat = categorias().indexOf(b.categoria) >= 0 ? b.categoria : categorizar(x);
  if (medio === 'Efectivo' && cat === SIN_CATEGORIA) cat = 'Discrecional';
  const ciclo = cicloDe(x.f);
  const hm = Utilities.formatDate(f, TZ, 'HH:mm').split(':');
  const fila = [x.f, (Number(hm[0]) * 60 + Number(hm[1])) / 1440, ciclo, desc, monto, x.medio, cat, 'Manual (app)', '', 'manual-' + f.getTime()];
  try { adelantarFijos([fila]); } catch (e) { Logger.log('Adelantar: ' + e); }
  const hoja = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA);
  hoja.getRange(hoja.getLastRow() + 1, 1, 1, 10).setValues([fila]);
  // Compartir con la pareja (marca de Registrar, cualquier categoría): entra de una vez a "Pagué yo" con el % elegido
  if (b.compartir && x.tipo === 'Compra') {
    const pct = pctOk(b.pct), debe = Math.round(monto * pct / 100);
    hojaComp(SpreadsheetApp.openById(SPREADSHEET_ID)).appendRow(['c-' + f.getTime(), x.f, 'Yo', desc, monto, pct, debe, cat, fila[9], 'Pendiente', '']);
    return { ok: true, categoria: cat, bolsa: debe };
  }
  return { ok: true, categoria: cat };
}

// Cambia la categoría de cualquier movimiento (pestaña Movimientos de la app).
// Al revisarlo se limpia la nota de "revisar".
function categorizarFila(b) {
  const fila = Number(b.fila), cat = String(b.categoria || '');
  if (categorias().indexOf(cat) < 0) return { error: 'categoría inválida' };
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), hoja = ss.getSheetByName(HOJA);
  if (!(fila >= 2 && fila <= hoja.getLastRow())) return { error: 'fila inválida' };
  const r = hoja.getRange(fila, 1, 1, 10).getValues()[0];
  if (String(r[3]) !== String(b.desc)) return { error: 'esa fila cambió, actualiza la lista' };
  const nota = String(r[7] || ''), limpia = nota === 'Asignar categoría a mano' || /revisar/i.test(nota) ? '' : nota;
  hoja.getRange(fila, 7, 1, 2).setValues([[cat, limpia]]);
  // Si el gasto está en una bolsa compartida, su categoría allá también se actualiza
  const id = String(r[9] || '') || idDeCelda(hoja.getRange(fila, 9).getFormula(), '');
  const c = id ? leerComp(ss).find(x => x.mov && x.mov === id) : null;
  if (c) hojaComp(ss).getRange(c.fila, 8).setValue(cat);
  return { ok: true };
}

// Movimientos para la pestaña de la app: los últimos 500, más nuevos primero.
// dudoso = sin categoría, con nota de revisar o sin monto. link = puente para abrir el correo.
function listaMovimientos(ss) {
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1;
  const ciclo = new Date(ss.getSheetByName('Resumen Mes').getRange('B2').getValue());
  const out = { movimientos: [], ciclo_actual: Utilities.formatDate(ciclo, TZ, 'yyyy-MM'), hoy: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd') };
  if (n < 1) return out;
  const desde = Math.max(0, n - 500), vs = hoja.getRange(2 + desde, 1, n - desde, 10).getValues(), fs = hoja.getRange(2 + desde, 9, n - desde, 1).getFormulas();
  const comp = {}; leerComp(ss).forEach(c => { if (c.mov && c.estado !== 'Excluido') comp[c.mov] = { id: c.id, estado: c.estado, pct: c.pct, base: Math.round(c.base), debe: Math.round(c.debe) }; });
  const hora = v => v instanceof Date ? Utilities.formatDate(v, TZ, 'HH:mm') : typeof v === 'number' ? Utilities.formatDate(new Date(Math.round(v * 1440) * 60000 + Date.UTC(1970, 0, 1)), 'UTC', 'HH:mm') : String(v || '');
  vs.forEach((r, i) => {
    if (!r[0]) return;
    const f = new Date(r[0]), nota = String(r[7] || ''), monto = r[4] === '' ? null : Number(r[4]) || 0;
    const fx = String(fs[i][0] || ''), idg = String(r[9] || '') || (/^[0-9a-f]{12,}$/.test(idDeCelda(fx, '')) ? idDeCelda(fx, '') : ''), q = fx.match(/"(\?m=[^"]+)"/), g = fx.match(/HYPERLINK\("(https:\/\/mail\.google\.com[^"]+)"/);
    out.movimientos.push({ fila: desde + i + 2, f: Utilities.formatDate(f, TZ, 'yyyy-MM-dd'), hora: hora(r[1]),
      ciclo: r[2] instanceof Date ? Utilities.formatDate(r[2], TZ, 'yyyy-MM') : String(r[2]).slice(0, 7),
      desc: String(r[3]), monto, medio: String(r[5]), cat: String(r[6]), nota,
      dudoso: r[6] === SIN_CATEGORIA || /revisar/i.test(nota) || monto === null,
      link: q ? q[1] : g ? g[1] : '', id: idg, comp: idg && comp[idg] ? comp[idg] : null });
  });
  out.movimientos.sort((a, b) => (b.f + b.hora).localeCompare(a.f + a.hora) || b.fila - a.fila);
  return out;
}

function guardarSaldos(b) {
  const n = (v, dec) => { const x = dec ? Math.round(Number(v) * 100) / 100 : Math.round(Number(v)); return isFinite(x) && x >= 0 && x < 1e9 ? x : null; };
  const v = { cuenta: n(b.cuenta), linea: n(b.linea), visa: n(b.visa), visaUsd: n(b.visaUsd, true), cmr: n(b.cmr) };
  if (Object.keys(v).some(k => v[k] === null)) return { error: 'revisa los montos' };
  const w = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName('Widget');
  w.getRange('B21').setValue(v.cuenta);
  w.getRange('B23').setValue(new Date());
  w.getRange('B43').setValue(v.linea);       // Línea usada (por pagar)
  w.getRange('B45').setValue(v.visa);        // Visa nacional por pagar
  w.getRange('B47').setValue(v.visaUsd);     // Visa internacional por pagar (USD)
  w.getRange('B48').setValue(v.cmr);         // CMR por pagar
  return { ok: true };
}

// ================= SEGUIMIENTO: ALERTAS, AVISO DIARIO Y RESUMEN SEMANAL =================
// Los correos llegan a tu propia cuenta (notificación en el iPhone). Se activan o desactivan en la hoja Config.
const fmtD = (d, f) => Utilities.formatDate(d, TZ, f || 'yyyy-MM-dd');
const plata = v => (Number(v) < 0 ? '-$' : '$') + Math.abs(Math.round(Number(v) || 0)).toLocaleString('es-CL');

function correo(asunto, lineas) {
  const url = String(widgetVals(SpreadsheetApp.openById(SPREADSHEET_ID)).url_app_web || '');
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Mi plata: ' + asunto, lineas.join('\n') + (url ? '\n\nAbrir la app: ' + url : ''));
}

function cicloActualKey(ss) { return fmtD(new Date(ss.getSheetByName('Resumen Mes').getRange('B2').getValue()), 'yyyy-MM'); }

// Revisa los movimientos que acaban de llegar y avisa una sola vez por día (límite, deuda nueva) o por ciclo (categoría).
function vigilar(filas) {
  if (!config().alertas) return;
  SpreadsheetApp.flush();
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), pv = planVsReal(ss), c = pv.control, w = widgetVals(ss);
  const props = PropertiesService.getScriptProperties(), hoyS = fmtD(new Date()), ciclo = cicloActualKey(ss);
  const una = k => { if (props.getProperty(k)) return false; props.setProperty(k, '1'); return true; };
  const compras = filas.filter(f => !esNoCompra(f[6]) && Number(f[4]) > 0);
  if (!compras.length) return;
  const avisos = [];
  if (compras.some(f => fmtD(f[0]) === hoyS) && c.disponible_hoy < 0 && una('al_lim_' + hoyS))
    avisos.push(['Te pasaste del límite de hoy: compensa ' + plata(c.compensar_hoy), 'Te pasaste del límite de hoy: llevas ' + plata(c.gastado_hoy) + ' de ' + plata(c.limite_hoy) +
      '. Puedes compensarlo de dos formas: registrar hoy un ingreso por ' + plata(c.compensar_hoy) + ' (en la app, medio Ingreso), o gastar menos los próximos días: tu límite baja de ' + plata(c.limite_hoy) + ' a ' + plata(c.limite_manana) + ' al día.']);
  c.cats_excedidas.forEach(x => {
    if (compras.some(f => f[6] === x.cat) && una('al_cat_' + ciclo + '_' + x.cat))
      avisos.push([x.cat + ' pasó su presupuesto', x.cat + ' pasó su presupuesto del mes: ' + plata(x.gastado) + ' de ' + plata(x.plan) + ' (' + plata(x.exceso) + ' de más).']);
  });
  const tarjeta = compras.filter(f => /^(Visa|CMR)/i.test(String(f[5])));
  if (tarjeta.length && Number(w.plata_propia) < 0 && una('al_deuda_' + hoyS))
    avisos.push(['Compra con tarjeta sin plata propia', 'Compraste con tarjeta sin plata propia: ' + tarjeta.map(f => plata(f[4]) + ' en ' + f[3]).join(', ') +
      '. Tu plata propia es ' + plata(w.plata_propia) + ', así que esto es deuda nueva y atrasa la salida de deudas.']);
  if (avisos.length) correo(avisos[0][0], avisos.map(a => a[1]).concat(['', 'Hoy te quedan ' + plata(Math.max(0, c.disponible_hoy)) + ' para gastos variables.']));
}

function lineasPagos(pagos, soloUrgentes) {
  return pagos.filter(p => p.estado !== 'pagado' && (!soloUrgentes || p.dias <= 3)).map(p =>
    (p.estado === 'atrasado' ? 'Atrasado: ' : p.dias === 0 ? 'Vence hoy: ' : 'Vence el ' + p.vence_txt + ': ') +
    p.deuda + (p.usd ? ', paga completo lo facturado (US$' + p.usd + ', unos ' + plata(p.plan) + ')' : ', el plan dice pagar ' + plata(p.plan)) +
    (p.bajo_minimo ? ' (es el mínimo del banco: el plan pedía ' + plata(p.plan_original) + ', y pagar menos genera mora)' : '') +
    (p.pagado ? ' (llevas ' + plata(p.pagado) + ', faltan ' + plata(p.falta) + ')' : '') + '.');
}

// Cada mañana: el límite del día, pagos por vencer y desvíos.
function avisoDiario() {
  const cfg = config(); if (!cfg.avisoDiario) return;
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), pv = planVsReal(ss), c = pv.control, w = widgetVals(ss), m = pv.meta;
  const l = [];
  l.push(c.var_queda > 0 ? 'Hoy puedes gastar ' + plata(c.limite_hoy) + ' en gastos variables. Quedan ' + c.dias_restantes + (c.dias_restantes === 1 ? ' día' : ' días') + ' y ' + plata(c.var_queda) + ' del presupuesto variable del mes.'
    : 'Ya usaste todo el presupuesto variable del mes (te pasaste ' + plata(-c.var_queda) + '). Hoy el límite es $0.');
  const pagos = lineasPagos(pv.pagos_plan || [], true); if (pagos.length) l.push('', 'Pagos del plan:'), pagos.forEach(x => l.push('- ' + x));
  if (c.cats_excedidas.length) l.push('', 'Categorías sobre su presupuesto:'), c.cats_excedidas.slice(0, 3).forEach(x => l.push('- ' + x.cat + ': ' + plata(x.gastado) + ' de ' + plata(x.plan)));
  if (Number(w.plata_propia) <= 0) l.push('', 'Tu plata propia es ' + plata(w.plata_propia) + ': cualquier compra con tarjeta es deuda nueva.');
  l.push('', 'Meta: libre de deudas en ' + m.fin_plan + '. Si sigues así: ' + m.fin_proy + '.');
  correo(c.var_queda > 0 ? 'hoy puedes gastar ' + plata(c.limite_hoy) : 'presupuesto variable agotado', l);
  limpiarAlertas();
}

// Cada semana: gasto de los últimos 7 días contra el presupuesto, el mes, la deuda y los pagos.
function resumenSemanal() {
  const cfg = config(); if (!cfg.resumenSemanal) return;
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), pv = planVsReal(ss), g = pv.curva_gasto, m = pv.meta;
  const hoy = new Date(), desde = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - 6), porCat = {};
  let semana = 0;
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1;
  if (n > 0) hoja.getRange(2, 1, n, 7).getValues().forEach(r => {
    if (!r[0] || new Date(r[0]) < desde || noVida(r[6])) return;
    const v = (r[6] === 'Ajuste compartido' && r[5] === 'Transferencia recibida' ? -1 : 1) * (Number(r[4]) || 0);
    semana += v; porCat[r[6]] = (porCat[r[6]] || 0) + v;
  });
  const presSemana = Math.round(g.plan_total * 7 / g.dias), top = Object.keys(porCat).sort((a, b) => porCat[b] - porCat[a]).slice(0, 4);
  const l = ['Últimos 7 días: gastaste ' + plata(semana) + ' en gastos de vida; el presupuesto de una semana es ' + plata(presSemana) +
    (semana > presSemana ? ' (' + plata(semana - presSemana) + ' de más).' : ' (' + plata(presSemana - semana) + ' bajo el presupuesto).')];
  if (top.length) l.push('', 'En qué se fue:'), top.forEach(k => l.push('- ' + k + ': ' + plata(porCat[k])));
  l.push('', 'En el mes: llevas ' + plata(g.real_hoy) + ' de ' + plata(g.plan_hoy) + ' presupuestados a la fecha. Si sigues así cierras en ' + plata(g.proy_fin) + ' de ' + plata(g.plan_total) + '.');
  const exc = pv.control.cats_excedidas; if (exc.length) l.push('Sobre presupuesto: ' + exc.slice(0, 3).map(x => x.cat + ' (' + plata(x.exceso) + ' de más)').join(', ') + '.');
  l.push('', 'Deuda: ' + plata(m.deuda_hoy) + ' hoy; el plan esperaba ' + plata(m.deuda_plan_hoy) + '.');
  l.push('Meta: libre de deudas en ' + m.fin_plan + '. Si sigues así: ' + m.fin_proy +
    (m.atraso_meses > 0 ? ' (' + m.atraso_meses + (m.atraso_meses === 1 ? ' mes' : ' meses') + ' de atraso).' : m.atraso_meses < 0 ? ' (adelantado).' : '.'));
  const pagos = lineasPagos(pv.pagos_plan || [], false); if (pagos.length) l.push('', 'Pagos del plan pendientes:'), pagos.forEach(x => l.push('- ' + x));
  correo('resumen semanal, gastaste ' + plata(semana) + ' de ' + plata(presSemana), l);
}

// Borra las marcas de alertas ya enviadas de días y ciclos anteriores.
function limpiarAlertas() {
  const props = PropertiesService.getScriptProperties(), hoyS = fmtD(new Date()), ciclo = cicloActualKey(SpreadsheetApp.openById(SPREADSHEET_ID));
  Object.keys(props.getProperties()).forEach(k => {
    if (/^al_(lim|deuda)_/.test(k) && k.indexOf(hoyS) < 0) props.deleteProperty(k);
    if (/^al_cat_/.test(k) && k.indexOf('al_cat_' + ciclo) !== 0) props.deleteProperty(k);
  });
}

// Crea o ajusta los triggers del aviso diario y el resumen semanal según la hoja Config. Lo llama cargar() una vez por hora.
const DIAS_SEMANA = { lunes: 'MONDAY', martes: 'TUESDAY', miercoles: 'WEDNESDAY', jueves: 'THURSDAY', viernes: 'FRIDAY', sabado: 'SATURDAY', domingo: 'SUNDAY' };
function asegurarTriggers(forzar) {
  const props = PropertiesService.getScriptProperties(), ahora = Date.now();
  if (!forzar && ahora - Number(props.getProperty('trig_check') || 0) < 3600000) return;
  props.setProperty('trig_check', String(ahora));
  const cfg = config(), dia = DIAS_SEMANA[sinTildes(cfg.resumenDia)] || 'SUNDAY';
  const firma = [cfg.avisoDiario, cfg.avisoHora, cfg.resumenSemanal, dia, cfg.resumenHora].join('|');
  const ts = ScriptApp.getProjectTriggers(), tiene = h => ts.some(t => t.getHandlerFunction() === h);
  if (props.getProperty('trig_firma') === firma && (!cfg.avisoDiario || tiene('avisoDiario')) && (!cfg.resumenSemanal || tiene('resumenSemanal'))) return;
  ts.forEach(t => { if (['avisoDiario', 'resumenSemanal'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
  if (cfg.avisoDiario) ScriptApp.newTrigger('avisoDiario').timeBased().everyDays(1).atHour(cfg.avisoHora).create();
  if (cfg.resumenSemanal) ScriptApp.newTrigger('resumenSemanal').timeBased().onWeekDay(ScriptApp.WeekDay[dia]).atHour(cfg.resumenHora).create();
  props.setProperty('trig_firma', firma);
}


// ================= PAGOS ADELANTADOS =================
// Un gasto fijo (categoría con día mayor que 0 en Calendario, como el arriendo) pagado en los últimos días del ciclo,
// cuando ese ciclo ya tiene un pago parecido (±15%) o ya cubrió el plan de esa categoría, es el pago del mes siguiente:
// pasa al ciclo siguiente.
const DIAS_ADELANTO = 5;
function adelantarFijos(filas) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID), cal = {};
  ss.getSheetByName('Calendario').getRange('A2:C19').getValues().forEach(r => { if (r[0] && Number(r[1]) > 0) cal[String(r[0])] = Number(r[2]) || 0; });
  (config().propias || []).forEach(x => { if (x.tipo === 'cuota') cal[x.nombre] = x.plan; });
  const candidatas = filas.filter(f => cal[f[6]] && Number(f[4]) > 0);
  if (!candidatas.length) return;
  const hoja = ss.getSheetByName(HOJA), n = hoja.getLastRow() - 1, suma = {}, montos = {};
  const k = (c, cat) => fmtD(new Date(c), 'yyyy-MM') + '|' + cat;
  const anotar = (key, v) => { suma[key] = (suma[key] || 0) + v; (montos[key] = montos[key] || []).push(v); };
  if (n > 0) hoja.getRange(2, 3, n, 5).getValues().forEach(r => { if (r[0] && cal[r[4]]) anotar(k(r[0], r[4]), Number(r[2]) || 0); });
  candidatas.forEach(f => {
    const c = new Date(f[2]), fin = diaSueldo(c.getFullYear(), c.getMonth());   // día del sueldo que cierra el ciclo
    const diasAlFin = Math.round((fin - new Date(f[0])) / 86400000);
    const key = k(c, f[6]), v = Number(f[4]);
    const repetido = (montos[key] || []).some(x => Math.abs(x - v) <= v * 0.15);   // ya hay un pago parecido este ciclo (el arriendo de este mes)
    if (diasAlFin >= 1 && diasAlFin <= DIAS_ADELANTO && (repetido || (suma[key] || 0) >= cal[f[6]] * 0.9)) {
      f[2] = new Date(c.getFullYear(), c.getMonth() + 1, 1);
      f[7] = 'Pago adelantado de ' + MESES_L[f[2].getMonth()] + (f[7] ? '. ' + f[7] : '');
    }
    anotar(k(f[2], f[6]), v);
  });
}

// Cambia a mano el ciclo (mes del presupuesto) de un movimiento: para pagos adelantados o atrasados.
function cambiarCiclo(b) {
  const fila = Number(b.fila), m = String(b.ciclo || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return { error: 'ciclo inválido' };
  const hoja = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(HOJA);
  if (!(fila >= 2 && fila <= hoja.getLastRow())) return { error: 'fila inválida' };
  const r = hoja.getRange(fila, 1, 1, 8).getValues()[0];
  if (String(r[3]) !== String(b.desc)) return { error: 'esa fila cambió, actualiza la lista' };
  const nuevo = new Date(Number(m[1]), Number(m[2]) - 1, 1), actual = new Date(r[2]);
  if (Math.abs((nuevo.getFullYear() * 12 + nuevo.getMonth()) - (actual.getFullYear() * 12 + actual.getMonth())) > 2) return { error: 'solo se puede mover hasta dos meses' };
  hoja.getRange(fila, 3).setValue(nuevo);
  const nota = String(r[7] || '').replace(/^Pago (adelantado|atrasado) de [a-z]+\.? ?/i, '');
  const natural = cicloDe(new Date(r[0])), kN = natural.getFullYear() * 12 + natural.getMonth(), kX = nuevo.getFullYear() * 12 + nuevo.getMonth();
  hoja.getRange(fila, 8).setValue(kX === kN ? nota : 'Pago ' + (kX > kN ? 'adelantado' : 'atrasado') + ' de ' + MESES_L[nuevo.getMonth()] + (nota ? '. ' + nota : ''));
  return { ok: true };
}


// ================= DÍA DEL SUELDO Y CICLO =================
// El sueldo llega el último día hábil del mes (sin sábados, domingos ni los feriados bancarios de la hoja Config,
// columna F; el 31 de diciembre los bancos no abren). El ciclo de un movimiento es el mes siguiente si ocurre
// desde el día del sueldo en adelante.
function diaSueldo(y, m) {
  const fer = (config().feriados || []);
  const d = new Date(y, m + 1, 0);
  while (d.getDay() === 0 || d.getDay() === 6 || fer.indexOf(fmtD(d)) >= 0) d.setDate(d.getDate() - 1);
  return d;
}
function cicloDe(fecha) {
  const f = new Date(fecha), dia = new Date(f.getFullYear(), f.getMonth(), f.getDate());
  return dia >= diaSueldo(f.getFullYear(), f.getMonth()) ? new Date(f.getFullYear(), f.getMonth() + 1, 1) : new Date(f.getFullYear(), f.getMonth(), 1);
}
