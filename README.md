# mi-plata

App web personal de finanzas (`index.html`, GitHub Pages) y su backend en Google Apps Script (`apps-script/`).

## Apps Script

- `apps-script/Codigo.gs`: lógica (lectura de correos, categorías, API de la app). Sin datos personales.
- `apps-script/Config.gs`: datos personales. No se versiona; ver `Config.example.gs`.
- Al subir cambios en `apps-script/`, GitHub Actions (`.github/workflows/apps-script.yml`) publica el código con `clasp`
  y actualiza la misma implementación de la app web, así la URL no cambia.

Secrets necesarios: `CLASPRC_JSON`, `SCRIPT_ID`, `DEPLOYMENT_ID`, `SCRIPT_CONFIG`.
