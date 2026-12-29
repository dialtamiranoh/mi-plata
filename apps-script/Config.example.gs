// Config.gs — datos personales del script. Copia este archivo como Config.gs con tus datos.
// En GitHub, el contenido completo de este archivo va en el secret SCRIPT_CONFIG.
const SPREADSHEET_ID = 'TU_ID_DE_PLANILLA';
const NOMBRE_PAREJA = 'Nombre';
const MEDIOS = ['Debito', 'Transferencia', 'Visa 0000', 'CMR 0000', 'Efectivo', 'Ingreso'];
// Reglas de categoría propias (se revisan antes que las generales). Texto sin tildes y en mayúsculas.
const REGLAS_PROPIAS = [
  [/MI UNIVERSIDAD/, 'Educacion'],
  [/MI PELUQUERIA/, 'Peluquería'],
];
// Transferencias a la pareja: rango del arriendo y monto del internet
const PAREJA_ARRIENDO = [200000, 260000];
const PAREJA_INTERNET = 10000;
