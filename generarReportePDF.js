// generarReportePDF.js — ACL Worker v4.1
// Genera el reporte de auditoría en HTML y lo convierte a PDF con CloudConvert
// Umbusk LLC · Auditoría Cívica Liberal
//
// CAMBIOS v2-v3.1 (jun-jul 2026): ver versiones anteriores del archivo en el
// historial. Resumen: resumen ejecutivo por Claude, detección de criterios
// en tabla markdown, Manual/Ficha reordenados, indicador general
// reemplazado por puntos clave, fondo crema de borde a borde, salto de
// página solo antes de la primera categoría, leyenda SÍ/SÍ*/NO, cuadro
// resumen por categoría, fix del párrafo de cierre pegado al último
// criterio ("la coletilla", v3.1), fix de niveles de riesgo (4 niveles
// reales: Bajo/Moderado/Alto/Crítico — "MUY ALTO" nunca existió).
//
// CAMBIOS v3.5 (16 jul 2026, sesión anterior):
//  37. Eliminado el mecanismo de "la coletilla" (marcador
//      @@CIERRE_AUDITORIA@@) — falló el 100% de las corridas reales
//      observadas. Ya no hacía falta: solo "Resultado por criterio" se
//      usaba realmente en el código.
//
// CAMBIOS v4.0 (16 jul 2026) — MIGRACIÓN A SALIDA ESTRUCTURADA:
//  38. ELIMINADO POR COMPLETO parsearReporte() y toda la familia de regex
//      que interpretaba texto libre de Claude (matchCat, matchCritTabla,
//      matchCrit, matchResultadoB, normalizarResultadoTabla). Motivo: cada
//      variación de formato que Claude decidía usar (tabla vs. prosa, con o
//      sin "LIBERAL" en "NIVEL DE RIESGO", encabezados con distinto
//      separador) rompía el parser de una forma distinta, y cada arreglo
//      era un parche reactivo sobre el síntoma más reciente, no sobre la
//      causa. La causa real: un modelo de lenguaje generando texto libre
//      nunca garantiza una forma exacta — no es un bug de nuestro código,
//      es una discordancia de arquitectura entre "texto libre" y "regex que
//      asume una forma fija".
//  39. analizarConClaude() (en worker.js) ahora usa la función de
//      Structured Outputs de la API de Claude (output_config.format, GA
//      para claude-sonnet-5, compatible con el pensamiento adaptativo) para
//      forzar que la respuesta sea JSON válido según
//      SCHEMA_ANALISIS_AUDITORIA — exactamente 7 categorías, cada criterio
//      con id/resultado/analisis. reporte_texto en la BD sigue siendo un
//      string de principio a fin, pero ahora ese string es JSON garantizado
//      en vez de markdown/prosa libre.
//  40. normalizarDatosEstructurados() reemplaza a parsearReporte(): ya no
//      "adivina" nada de un texto ambiguo, solo organiza datos que la API
//      ya garantizó válidos (agrega el nombre de cada categoría, cuenta
//      resultados, calcula el puntaje). Un fallo aquí solo puede significar
//      que el JSON no vino con la forma esperada — imposible en auditorías
//      nuevas, posible solo si se intenta reprocesar una auditoría vieja
//      (pre-16-jul-2026) cuyo reporte_texto todavía es markdown; el error
//      lo dice explícitamente en vez de fallar en silencio.
//  41. generarResumenEjecutivo() ya no recibe reporteTexto ni hace
//      reporteTexto.slice(0, 6000) como contexto — arma su propio resumen
//      compacto a partir de los datos ya estructurados
//      (resumirParaPrompt()), sin depender de dónde cae el corte de 6000
//      caracteres en un texto narrativo.
//  42. normalizarResultadoTabla() eliminada — dead code. Ya no hace falta
//      "normalizar" el resultado de un criterio: el schema garantiza que
//      solo puede venir como SI | SI_MATIZ | NO | NA.
//
// Para depurar una auditoría nueva ya no hace falta SUBSTRING a ciegas:
//   SELECT jsonb_array_length(reporte_texto::jsonb -> 'categorias')
//   FROM auditorias WHERE id = '...';
//
//   SELECT jsonb_pretty(reporte_texto::jsonb -> 'categorias' -> 6) -- cat. VII
//   FROM auditorias WHERE id = '...';


// CAMBIOS v4.2 (16 jul 2026):
//  43. FIX: el schema no pedía el campo "pregunta" (enunciado del
//      criterio) — solo id/resultado/analisis. generarHTML() siempre
//      esperó crit.pregunta para mostrarlo junto al código (ej. "C-01:
//      ¿...?"), pero como nunca se pidió, llegaba vacío en todos los
//      reportes generados con el pipeline nuevo. Agregado a
//      SCHEMA_ANALISIS_AUDITORIA como campo required; no hizo falta tocar
//      normalizarDatosEstructurados() ni generarHTML(), porque ambos ya
//      pasaban/leían ese campo — solo faltaba pedírselo a Claude.
//
// CAMBIOS v4.3 (16 jul 2026):
//  44. FIX: en una auditoría real (Ley de Hidrocarburos) Claude anidó
//      C-24/C-25/C-26 bajo la clave "V" en vez de "VI", dejando la
//      Categoría VI vacía — los 28 criterios estaban completos y bien
//      evaluados, solo mal ubicados. El schema garantiza que las 7 claves
//      existan, pero no que Claude clasifique bien cada criterio dentro
//      de ellas (es contenido, no forma). Se agregó CRITERIO_A_CATEGORIA,
//      un mapa fijo id→categoría conocido de antemano;
//      normalizarDatosEstructurados() ahora aplana todos los criterios
//      recibidos e ignora bajo qué clave llegaron, reclasificándolos con
//      ese mapa. Log nuevo: conteo de criterios por categoría en cada
//      corrida, y aviso si el total no da 28.
//
// CAMBIOS v4.4 (31 jul 2026) — PESOS DE CRITERIOS:
//  45. normalizarDatosEstructurados() y generarReportePDF() aceptan un
//      tercer/quinto parámetro opcional `pesosCriterios` — objeto
//      {id: peso}, ej. {"C-01": 1.5}. El puntaje ahora es un promedio
//      PONDERADO por criterio (peso por defecto 1 si el id no está en el
//      objeto), en vez de tratar los 28 criterios como si pesaran igual.
//      Si pesosCriterios llega vacío o undefined, el resultado es
//      matemáticamente idéntico al de antes de este cambio — no hace
//      falta que nadie edite nada en /admin/pesos para que el sistema
//      siga funcionando exactamente igual que hoy.
//
// CAMBIOS v4.6 (9 ago 2026) — SE ELIMINAN LOS DESCALIFICADORES:
//  46. Entre el 31 jul y hoy existió también un campo "Indispensable" por
//      criterio (tarjeta roja: un NO ahí forzaba el puntaje a 0% sin
//      importar el resto). Roberto y Moisés acordaron descartarlo junto
//      con la definición final del Test (40 criterios/12 categorías): la
//      calificación de una auditoría es, de aquí en adelante, siempre y
//      únicamente el promedio ponderado de abajo — sin excepciones ni
//      forzados. Quitados: leerPesoYDescalificador() (reemplazada por
//      leerPeso(), sin el campo descalificador), las variables
//      `descalificado`/`criteriosDescalificadores`, y su rama de log. Un
//      criterio que haya quedado guardado en el formato enriquecido
//      {peso, descalificador} de esa etapa intermedia sigue leyendo su
//      peso con normalidad — el campo descalificador, si existe, ya no se
//      lee ni se usa para nada. generarPresentacionPDF.js (v2.9) recibe el
//      mismo tratamiento — ver su propio changelog.
//
// CAMBIOS v4.1 (20 ago 2026) — DISCLAIMER DE PORTADA:
//  47. generarReportePDF() acepta un sexto parámetro opcional
//      `disclaimer` (texto plano, ej. desde prompts_productos, clave
//      "disclaimer_reporte") — se inyecta literal (escapado con esc(),
//      sin pasar por Claude) centrado al pie de la portada, aprovechando
//      que .portada-body ya tiene flex:1 (cualquier hermano que venga
//      después queda empujado al fondo, sin tocar el resto del layout).
//      Si llega null (la clave todavía no existe en prompts_productos),
//      no se muestra nada — no bloquea la generación del reporte.
//
// CAMBIOS v4.1.1 (naming, 27 ago 2026) — RENOMBRE PÚBLICO DEL PRODUCTO:
//  48. El producto que este archivo genera pasa a llamarse "Auditoría" de
//      cara al ciudadano (antes "Reporte") — decisión de Moisés/Roberto/
//      Felipe. Solo se tocó texto VISIBLE en el HTML/PDF final (etiqueta
//      de portada, título de la sección de criterios, <title> del
//      documento) — nada de la lógica, el schema, ni los nombres internos
//      de función/variable, que siguen diciendo "Reporte" a propósito
//      (cambiarlos habría sido un refactor sin beneficio real, con riesgo
//      de romper algo). Dos frases se reescribieron en vez de solo
//      sustituir la palabra, porque un reemplazo literal de "Reporte" por
//      "Auditoría" ahí habría chocado con el nombre del proyecto entero
//      ("Auditoría Cívica Liberal") — ver el detalle en cada punto.

// CAMBIOS v4.1.2 (24 sep 2026) — AUDITORÍA DEL CÁLCULO DEL PUNTAJE:
//  49. Resumen ejecutivo: generarResumenEjecutivo() todavía hacía
//      resumirParaPrompt(datos).slice(0, 6000) (el punto 41 de v4.0 decía
//      que ese corte se había eliminado, pero seguía en el código). Con 39
//      criterios el texto pasa de 25.000 caracteres, así que el modelo solo
//      veía los primeros ~9-10 criterios y el resumen/puntos clave ignoraban
//      las categorías V a XII (incluidos el único SÍ y varios SÍ*). Ahora se
//      envía el análisis completo (con tope de seguridad de 60.000
//      caracteres y aviso en el log) y se agrega al prompt la lista explícita
//      de criterios con SÍ o SÍ*, para que las fortalezas no se omitan.
//  50. Titular "X de 39": el prompt contaba los N/A dentro de "criterios
//      evaluados". Ahora recibe "N aplicables de 39" y una regla que exige
//      cuantificar siempre sobre los aplicables.
//  51. Se elimina la compuerta `siPlenos > 0` del puntaje: una auditoría
//      con 0 SÍ y varios SÍ* quedaba "sin total general", mientras que una
//      con 1 SÍ y 27 NO tenía puntaje. Ahora el puntaje es null solo si no
//      hay ningún criterio aplicable (denominador 0).
//  52. Transparencia: la Ficha y la leyenda explican la fórmula (SÍ=1,
//      SÍ*=0,5, NO=0, N/A fuera), muestran la suma ponderada exacta
//      (numerador/denominador) y si los pesos son uniformes o variables.
//      normalizarDatosEstructurados() devuelve el objeto `calculo` con esos
//      datos.
//  53. Integridad: normalizarDatosEstructurados() lanza un Error con
//      codigo 'REPORTE_INCOMPLETO' (y err.detalle) si los ids recibidos no
//      son exactamente los C-01..C-39 una sola vez cada uno, o si algún
//      `resultado` no es SI|SI_MATIZ|NO|NA. Antes solo avisaba en el log y
//      calculaba el puntaje con lo que hubiera llegado. worker.js debería
//      capturar ese código y reintentar la llamada a Claude.

'use strict';

const fs      = require('fs');
const path    = require('path');
const Anthropic = require('./clienteIA');

// ── Constantes doctrinales ──────────────────────────────────────────────────

const URL_MANUAL = 'https://liberalmente.app/manual-de-liberalismo.pdf';

// v5.0 (9 ago 2026) — TEST DE LIBERTAD DEFINITIVO: 40 criterios en 12
// categorías (Test v5 Temático, redacción final de Roberto, derivado del
// Manual Cívico Liberal v5 — un capítulo por categoría). Reemplaza por
// completo la estructura de desarrollo (28 criterios, 7 categorías) que
// estuvo en producción desde el 16 de julio. Las auditorías previas hechas
// bajo esa estructura vieja fueron eliminadas a propósito antes de este
// cambio (decisión de Moisés, 9 ago 2026) — por eso este archivo no
// necesita entender ambas estructuras a la vez, solo la nueva.
const CATEGORIAS_NOMBRES = {
  'I':    'Dignidad y Autonomía Individual',
  'II':   'Mercado, Propiedad y Función Empresarial',
  'III':  'Instituciones y Estado de Derecho',
  'IV':   'Competencia y Rechazo al Rentismo',
  'V':    'Bienes Comunes, Externalidades y Sostenibilidad',
  'VI':   'Límites y Función del Estado',
  'VII':  'Desarrollo y Complejidad Económica',
  'VIII': 'Pobreza, Desigualdad y Política Social',
  'IX':   'Educación y Cultura Cívica',
  'X':    'Democracia, República y Ciudadanía',
  'XI':   'Soberanía y Orden Internacional',
  'XII':  'Integridad Semántica',
};

// ── Schema de Structured Outputs para analizarConClaude() (worker.js) ───────
// Se define y exporta desde aquí porque este archivo es "el dueño" de la
// forma que debe tener un reporte de auditoría — worker.js solo lo importa
// y lo pasa en output_config.format. Cero campos opcionales a propósito: la
// API limita a 24 parámetros opcionales por request, y este diseño no
// necesita ninguno (todo required = grammar más simple y liviana).

// v4.1 (16 jul 2026): la API rechazó el diseño original con un 400 —
// "For 'array' type, 'minItems' values other than 0 or 1 are not
// supported". El minItems/maxItems que usaba para garantizar "exactamente
// N categorías" no es una opción real en Structured Outputs. Se logra la
// misma garantía sin arreglos con longitud forzada: en vez de un ARREGLO
// de categorías, "categorias" es un OBJETO con una clave fija por cada
// número romano, todas marcadas "required" — los objetos con propiedades
// required sí están soportados sin esta restricción.
// normalizarDatosEstructurados() se encarga de convertir ese objeto de
// vuelta a la forma de arreglo que usa generarHTML().
//
// IMPORTANTE para la próxima vez que cambie la estructura del Test: esta
// lista, CATEGORIAS_NOMBRES y CRITERIO_A_CATEGORIA son las TRES piezas que
// hay que actualizar juntas, a mano, en el código — el sistema no lee la
// estructura de la base de datos (ver el aviso completo más abajo, junto a
// CRITERIO_A_CATEGORIA).
const NUMEROS_CATEGORIA = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

// Mapa fijo criterio → categoría, según la estructura real del Test de
// Libertad (40 criterios, 12 categorías: I=4, II=5, III=4, IV=3, V=3,
// VI=7, VII=2, VIII=4, IX=2, X=2, XI=2, XII=2). Se usa en
// normalizarDatosEstructurados() para volver a clasificar cada criterio
// por su propio id, sin confiar en bajo qué clave de categoría lo haya
// anidado Claude — ver v4.3 en el changelog.
//
// RECORDATORIO (vigente desde el 2 ago 2026, aplicado hoy 9 ago): el
// sistema NO lee esta estructura de la base de datos — Structured Outputs
// necesita que el schema completo esté fijo en el código en el momento
// exacto de cada llamado a Claude, no se puede armar en vivo. La próxima
// vez que la doctrina defina una estructura distinta, hay que volver a
// tocar este archivo a mano (CATEGORIAS_NOMBRES, NUMEROS_CATEGORIA,
// CRITERIO_A_CATEGORIA, y el bloque schemaCategoriaUnica() de más abajo) —
// no es un problema de arquitectura abierto, es una actualización acotada
// y conocida, igual que esta.
const CRITERIO_A_CATEGORIA = (() => {
  // 13 ago 2026 — actualizado para el Test corregido (39 criterios, sin el
  // duplicado C-11 ni los saltos que tenía la versión anterior). Ver
  // conversación del 12-13 ago para el detalle de cómo se recalculó cada rango.
  const rangos = {
    I:    [1, 4],
    II:   [5, 9],
    III:  [10, 14],
    IV:   [15, 17],
    V:    [18, 20],
    VI:   [21, 26],
    VII:  [27, 28],
    VIII: [29, 31],
    IX:   [32, 33],
    X:    [34, 35],
    XI:   [36, 37],
    XII:  [38, 39],
  };
  const mapa = {};
  for (const [num, [desde, hasta]] of Object.entries(rangos)) {
    for (let n = desde; n <= hasta; n++) {
      mapa[`C-${String(n).padStart(2, '0')}`] = num;
    }
  }
  return mapa;
})();

// v4.1.2: total de criterios que debe traer toda auditoría, derivado del mapa
// (fuente única de verdad) en vez de un 39 escrito a mano en varios sitios.
const TOTAL_CRITERIOS_ESPERADO = Object.keys(CRITERIO_A_CATEGORIA).length;
const RESULTADOS_VALIDOS = ['SI', 'SI_MATIZ', 'NO', 'NA'];

function schemaCriterios() {
  return {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Código del criterio, formato "C-01" a "C-39".',
        },
        pregunta: {
          type: 'string',
          description: 'El enunciado completo y exacto de la pregunta de este criterio, tal como aparece en el Test de Libertad (prompt_analisis). No lo resumas ni lo parafrasees.',
        },
        resultado: {
          type: 'string',
          enum: ['SI', 'SI_MATIZ', 'NO', 'NA'],
          description: 'SI: se cumple plenamente. SI_MATIZ: se cumple con reservas o matices. NO: no se cumple. NA: no aplica a este documento.',
        },
        analisis: {
          type: 'string',
          description: 'De 3 a 5 oraciones en prosa razonada explicando el resultado, citando artículos o elementos concretos del documento cuando aplique.',
        },
        articulos: {
          type: 'string',
          description: 'Números o identificadores de los artículos, secciones o disposiciones del documento en los que se basa este resultado, separados por punto y coma si hay más de uno (ej. "Artículo 12; Artículo 45; Disposición Transitoria Segunda"). Usa exactamente cómo el documento los llama. Cadena vacía solo si el criterio evalúa el documento como un todo y no hay artículos específicos que citar.',
        },
      },
      required: ['id', 'pregunta', 'resultado', 'analisis', 'articulos'],
      additionalProperties: false,
    },
  };
}

// v6.0 (10 ago 2026) — FIX CRÍTICO: SCHEMA APLANADO, SIN CATEGORÍAS
// ANIDADAS. Al activar el Test de 12 categorías, la primera auditoría real
// falló con un 400 de la API: "The compiled grammar is too large... Simplify
// your tool schemas". La causa: pedirle a Claude que anidara cada criterio
// bajo una de 12 claves de categoría (cada una repitiendo la misma
// estructura completa) infla demasiado la "gramática" que Structured
// Outputs compila para forzar el formato — funcionaba con 7 categorías,
// dejó de funcionar con 12.
//
// La solución no complica nada — al contrario, simplifica: el código
// nunca confió en bajo qué categoría anidaba Claude cada criterio (ver
// CRITERIO_A_CATEGORIA y su changelog, v4.3, 16 jul 2026) — cada uno se
// reclasifica siempre por su propio id, en código. Es decir, la estructura
// por categorías del schema no le daba ninguna garantía real que el código
// no fuera a recalcular de todas formas. Ahora Claude entrega una lista
// PLANA de los 40 criterios (sin agrupar), y normalizarDatosEstructurados()
// los reparte en sus 12 categorías exactamente como ya lo hacía. La función
// schemaCategoriaUnica() (el molde que se repetía 12 veces) queda eliminada
// por no usarse más.
const SCHEMA_ANALISIS_AUDITORIA = {
  type: 'object',
  properties: {
    criterios: schemaCriterios(),
    alertas: {
      type: 'array',
      description: 'Alertas principales del documento. Arreglo vacío si no hay ninguna.',
      items: {
        type: 'object',
        properties: {
          titulo:      { type: 'string' },
          gravedad:    { type: 'string', enum: ['ALTA', 'MODERADA-ALTA', 'MODERADA', 'BAJA'] },
          descripcion: { type: 'string', description: '2 a 4 oraciones describiendo la alerta.' },
          criterios:   { type: 'array', items: { type: 'string' }, description: 'Códigos relacionados, ej. ["C-19","C-08"].' },
        },
        required: ['titulo', 'gravedad', 'descripcion', 'criterios'],
        additionalProperties: false,
      },
    },
  },
  required: ['criterios', 'alertas'],
  additionalProperties: false,
};

// ── Helpers de HTML ──────────────────────────────────────────────────────────

function esc(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Como esc(), pero además inserta la nota doctrinal cuando el texto
// menciona "efecto comadreja". Complementa (no reemplaza) el link fijo que
// vive en la Ficha y en la leyenda de riesgo — ver changelog v3.0.
function conNotaComadreja(textoPlano) {
  const escapado = esc(textoPlano);
  return escapado.replace(
    /efecto comadreja/gi,
    (match) => `${match} <a href="${URL_MANUAL}" class="nota-doctrinal">(consultar el Manual de Liberalismo)</a>`
  );
}

function badgeResultado(resultado) {
  if (!resultado) return '';
  if (resultado === 'SI_MATIZ')
    return `<span class="criterio-resultado si-matiz">! SÍ*</span>`;
  if (resultado === 'SI')
    return `<span class="criterio-resultado si">✓ SÍ</span>`;
  if (resultado === 'NO')
    return `<span class="criterio-resultado no">✗ NO</span>`;
  return `<span class="criterio-resultado na">— N/A</span>`;
}

function colorAlerta(gravedad) {
  const g = (gravedad || '').toUpperCase();
  if (g === 'ALTA')                   return { fondo: '#FEF0F0', borde: '#EDAAAA', badge: '#C41230' };
  if (g.includes('MODERADA'))         return { fondo: '#F8F3E6', borde: '#D4C080', badge: '#B8860B' };
  return                                     { fondo: '#E8F0F7', borde: '#B5CDE0', badge: '#2A6496' };
}

// ── CSS del reporte (sin cambios respecto a v3.1, salvo .portada-disclaimer) ─

const CSS = `
  @page {
    size: A4;
    margin: 18mm 18mm 22mm 18mm;
    @bottom-right {
      content: counter(page) " / " counter(pages);
      font-family: Arial, Helvetica, sans-serif;
      font-size: 9px;
      color: #8A8478;
    }
  }

  @page portada {
    margin: 0;
  }

  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

  :root {
    --bg:            #F7F5F0;
    --bg-alt:        #EDEBE4;
    --bg-card:       #FFFFFF;
    --border:        #D4CFC4;
    --border-subtle: #E8E4DC;
    --text:          #1A1A1A;
    --text-mid:      #4A4A4A;
    --text-muted:    #8A8478;
    --accent:        #C41230;
    --teal:          #2A6496;
    --gold:          #B8860B;
    --gold-soft:     #F8F3E6;
    --green:         #1A6B3C;
    --green-soft:    #EBF5EE;
    --serif:         Georgia, 'Times New Roman', serif;
    --sans:          Arial, Helvetica, sans-serif;
  }

  html {
    background: var(--bg);
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  body {
    font-family: var(--sans);
    background: var(--bg);
    color: var(--text);
    font-size: 13px;
    line-height: 1.6;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
    orphans: 3;
    widows: 3;
  }

  .portada {
    page: portada;
    break-after: page;
    background: var(--bg);
    width: 100%;
    min-height: 250mm;
    display: flex;
    flex-direction: column;
  }

  .portada-cinta { height: 5px; background: var(--accent); flex-shrink: 0; }

  .portada-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 28px 52px 24px;
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }

  .portada-logo { font-family: var(--serif); font-size: 22px; letter-spacing: -0.02em; }
  .portada-logo strong { font-weight: 700; }
  .portada-logo span   { font-weight: 400; }

  .portada-meta-header {
    font-size: 11px; color: var(--text-muted);
    text-align: right; line-height: 1.5;
  }

  .portada-body {
    flex: 1;
    padding: 40px 52px 0;
    display: flex;
    flex-direction: column;
  }

  .portada-disclaimer {
    flex-shrink: 0;
    padding: 14px 52px 26px;
    text-align: center;
    font-size: 10px;
    color: var(--text-muted);
    line-height: 1.5;
    font-style: italic;
  }

  .portada-etiqueta {
    font-size: 10px; font-weight: 600;
    letter-spacing: 0.12em; text-transform: uppercase;
    color: var(--accent); margin-bottom: 16px;
  }

  .portada-titulo {
    font-family: var(--serif);
    font-size: 28px; font-weight: 700;
    line-height: 1.2; letter-spacing: -0.02em;
    color: var(--text); max-width: 560px; margin-bottom: 10px;
  }

  .portada-subtitulo {
    font-size: 13px; color: var(--text-mid);
    font-style: italic; font-family: var(--serif); margin-bottom: 20px;
  }

  .puntos-clave {
    list-style: none;
    margin: 0 0 16px 0;
    padding: 0;
  }

  .puntos-clave li {
    position: relative;
    padding-left: 16px;
    margin-bottom: 4px;
    font-size: 12px;
    color: var(--text-mid);
    line-height: 1.35;
    font-weight: 400;
  }

  .puntos-clave li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 6px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--accent);
  }

  .resumen-portada-bloque {
    margin-top: 6px;
  }

  .resumen-categorias-tabla--compacta th,
  .resumen-categorias-tabla--compacta td {
    padding: 4px 6px;
    font-size: 9.5px;
  }

  .nota-final-texto {
    margin-top: 12px;
    font-size: 11px;
    color: var(--text-mid);
    line-height: 1.55;
    font-weight: 300;
  }

  .nota-doctrinal {
    color: var(--accent);
    text-decoration: underline;
  }

  .seccion-cabecera {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 28px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--border);
    page-break-after: avoid;
  }

  .seccion-label {
    font-size: 10px; font-weight: 600;
    letter-spacing: 0.12em; text-transform: uppercase; color: var(--accent);
  }

  .seccion-referencia {
    font-size: 11px; color: var(--text-muted);
  }

  .seccion-titulo-principal {
    font-family: var(--serif);
    font-size: 17px; font-weight: 700;
    letter-spacing: -0.01em; color: var(--text);
    margin-bottom: 24px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--border-subtle);
    line-height: 1.3;
    page-break-after: avoid;
  }

  .resumen-bloque {
    break-before: page;
  }

  .resumen-texto {
    font-size: 12.5px; color: var(--text-mid);
    line-height: 1.8; font-weight: 300;
  }

  .resumen-texto p { margin-bottom: 10px; }
  .resumen-texto p:last-child { margin-bottom: 0; }

  .ficha-bloque {
    break-before: page;
  }

  .ficha-tabla { width: 100%; border-collapse: collapse; margin-top: 8px; }
  .ficha-tabla tr { border-bottom: 1px solid var(--border-subtle); }
  .ficha-tabla tr:last-child { border-bottom: none; }
  .ficha-tabla td { padding: 10px 12px; font-size: 12.5px; vertical-align: top; }
  .ficha-tabla td:first-child {
    width: 180px; font-size: 10px; font-weight: 600;
    letter-spacing: 0.08em; text-transform: uppercase;
    color: var(--text-muted); padding-top: 12px;
  }
  .ficha-tabla td:last-child { color: var(--text); }

  .categoria-bloque-primera {
    break-before: page;
  }

  .categoria-titulo {
    font-family: var(--serif);
    font-size: 14px; font-weight: 700;
    letter-spacing: -0.01em; color: var(--text);
    padding: 12px 0 10px;
    border-top: 2px solid var(--accent);
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 4px;
    page-break-after: avoid;
  }

  .categoria-num-roman {
    font-size: 10px; font-weight: 400;
    color: var(--accent); letter-spacing: 0.06em; text-transform: uppercase;
    flex-shrink: 0;
  }

  .criterio {
    padding: 14px 0;
    border-bottom: 1px solid var(--border-subtle);
    page-break-inside: avoid;
  }
  .criterio:last-child { border-bottom: none; }

  .criterio-header {
    display: flex;
    align-items: flex-start;
    gap: 12px; margin-bottom: 7px;
  }

  .criterio-codigo {
    font-size: 10px; font-weight: 700;
    letter-spacing: 0.08em; color: var(--text-muted);
    flex-shrink: 0; margin-top: 2px; min-width: 30px;
  }

  .criterio-pregunta {
    font-size: 12px; font-weight: 600;
    color: var(--text); line-height: 1.4; flex: 1;
  }

  .criterio-resultado {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10.5px; font-weight: 700;
    letter-spacing: 0.04em;
    padding: 3px 9px; border-radius: 2px;
    white-space: nowrap;
  }
  .criterio-resultado.si       { background: var(--green-soft); color: var(--green); border: 1px solid #A8D5BA; }
  .criterio-resultado.si-matiz { background: var(--gold-soft);  color: var(--gold);  border: 1px solid #D4C080; }
  .criterio-resultado.no       { background: #FEF0F0; color: var(--accent); border: 1px solid #EDAAAA; }
  .criterio-resultado.na       { background: var(--bg); color: var(--text-muted); border: 1px solid var(--border); }

  .leyenda-resultados {
    background: var(--bg-alt);
    border: 1px solid var(--border);
    border-radius: 2px;
    padding: 16px 18px;
    margin-bottom: 24px;
    page-break-inside: avoid;
  }

  .leyenda-titulo {
    font-size: 10px; font-weight: 700;
    letter-spacing: 0.1em; text-transform: uppercase;
    color: var(--text-muted); margin-bottom: 10px;
  }

  .leyenda-item {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 6px;
    font-size: 11.5px;
    color: var(--text-mid);
    line-height: 1.5;
  }
  .leyenda-item:last-child { margin-bottom: 0; }

  .alineacion-bloque {
    display: flex;
    align-items: baseline;
    gap: 16px;
    margin-bottom: 14px;
  }
  .alineacion-numero {
    font-family: var(--serif);
    font-weight: 700;
    font-size: 40px;
    color: var(--accent);
    line-height: 1;
  }
  .alineacion-label {
    font-size: 12px;
    color: var(--text-mid);
    max-width: 160px;
    line-height: 1.4;
  }
  .alineacion-desglose {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
    margin-top: 4px;
  }
  .alineacion-badge {
    padding: 3px 9px;
    border-radius: 2px;
    font-size: 10.5px;
    font-weight: 700;
    border: 1px solid;
  }
  .alineacion-badge.si       { background: var(--green-soft); color: var(--green); border-color: #A8D5BA; }
  .alineacion-badge.si-matiz { background: var(--gold-soft);  color: var(--gold);  border-color: #D4C080; }
  .alineacion-badge.no       { background: #FEF0F0; color: var(--accent); border-color: #EDAAAA; }
  .alineacion-badge.na       { background: var(--bg); color: var(--text-muted); border-color: var(--border); }

  .criterio-analisis {
    margin-left: 42px;
    font-size: 12px; color: var(--text-mid);
    line-height: 1.65; font-weight: 300;
  }

  .resumen-categorias-tabla {
    width: 100%;
    border-collapse: collapse;
    font-size: 11.5px;
  }
  .resumen-categorias-tabla th {
    text-align: left;
    font-size: 9.5px; font-weight: 700;
    letter-spacing: 0.06em; text-transform: uppercase;
    color: var(--text-muted);
    padding: 8px 10px;
    border-bottom: 2px solid var(--accent);
  }
  .resumen-categorias-tabla th:not(:first-child),
  .resumen-categorias-tabla td:not(:first-child) {
    text-align: center;
  }
  .resumen-categorias-tabla td {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border-subtle);
    color: var(--text-mid);
  }
  .resumen-categorias-tabla tfoot td {
    font-weight: 700;
    color: var(--text);
    border-top: 2px solid var(--accent);
    border-bottom: none;
  }

  .alertas-bloque {
    break-before: page;
  }

  .alertas-titulo {
    font-family: var(--serif);
    font-size: 17px; font-weight: 700;
    color: var(--text); margin-bottom: 22px;
    padding-bottom: 12px;
    border-bottom: 1px solid var(--border-subtle);
    page-break-after: avoid;
  }

  .alerta {
    margin-bottom: 18px;
    border-radius: 2px;
    overflow: hidden;
    border: 1px solid var(--border);
    page-break-inside: avoid;
  }

  .alerta-header {
    display: flex; align-items: center;
    gap: 10px; padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }

  .alerta-num {
    font-size: 10px; font-weight: 700;
    letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted);
    flex-shrink: 0;
  }

  .alerta-titulo-texto {
    font-family: var(--serif);
    font-size: 13px; font-weight: 700;
    flex: 1; line-height: 1.3; color: var(--text);
  }

  .alerta-gravedad {
    font-size: 10px; font-weight: 700;
    letter-spacing: 0.08em; text-transform: uppercase;
    padding: 3px 8px; border-radius: 2px; color: white;
    flex-shrink: 0;
  }

  .alerta-cuerpo {
    padding: 14px 16px;
    font-size: 12px; line-height: 1.65;
    color: var(--text-mid); background: white; font-weight: 300;
  }

  .alerta-criterios { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }

  .alerta-c-tag {
    font-size: 10px; font-weight: 600;
    padding: 2px 7px; border-radius: 2px;
    background: var(--bg); color: var(--text-muted);
    border: 1px solid var(--border); letter-spacing: 0.04em;
  }

  .pie-pagina {
    margin-top: 28px;
    padding-top: 12px;
    border-top: 1px solid var(--border-subtle);
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 10px;
    color: var(--text-muted);
    page-break-inside: avoid;
    page-break-before: avoid;
  }

  .pie-logo {
    font-family: var(--serif); font-size: 11px;
    font-weight: 700; color: var(--text-muted);
  }
`;

// ── Normalizar los datos ya estructurados (reemplaza a parsearReporte) ──────
// Ya no interpreta texto ambiguo: solo organiza un JSON que la API de
// Claude ya garantizó válido según SCHEMA_ANALISIS_AUDITORIA. Si esto
// lanza un error, significa que reporte_texto no es JSON (probablemente
// una auditoría de antes del 16 jul 2026, previa a esta migración).
//
// v4.4 (31 jul 2026): tercer parámetro opcional `pesosCriterios` —
// {id: peso}, ej. {"C-01": 1.5}. Un criterio ausente de este objeto pesa 1
// (comportamiento idéntico al de antes de este cambio). El llamador
// (worker.js) es responsable de leer los pesos vigentes de
// configuracion_doctrinal y pasarlos aquí — esta función no toca la base
// de datos.

function normalizarDatosEstructurados(reporteJSON, auditoria_id = 'N/A', pesosCriterios = {}) {
  let resultado;
  try {
    resultado = typeof reporteJSON === 'string' ? JSON.parse(reporteJSON) : reporteJSON;
  } catch (err) {
    throw new Error(
      `[${auditoria_id}] reporte_texto no es JSON válido — ¿es una auditoría de antes de la ` +
      `migración a salida estructurada (16 jul 2026)? Ese formato ya no es compatible; ` +
      `bórrala con /eliminar-auditoria y reprocésala desde cero. Detalle: ${err.message}`
    );
  }

  // v6.0 (10 ago 2026): "criterios" llega ya como una lista plana (ver el
  // fix del schema, más arriba) — ya no hace falta revisar si faltó alguna
  // de las claves de categoría, porque Claude ya no elige ninguna clave.
  const todosLosCriteriosRecibidos = resultado.criterios || [];
  if (todosLosCriteriosRecibidos.length === 0) {
    console.warn(`   ⚠️ [${auditoria_id}] La respuesta no trajo ningún criterio.`);
  }

  // Cada criterio se clasifica en su categoría real usando
  // CRITERIO_A_CATEGORIA, un mapa fijo que no depende de nada que escriba
  // Claude — se mantiene esta reclasificación aunque el schema ya no
  // anide por categoría, como red de seguridad ante un id inesperado
  // (ver el aviso de sinMapeoConocido más abajo).
  // v4.1.2 (punto 53) — VERIFICACIÓN DE INTEGRIDAD. Antes, un id duplicado,
  // faltante o desconocido solo generaba un aviso en el log y el puntaje se
  // calculaba igual con lo que hubiera llegado (un id desconocido incluso
  // desaparecía del cálculo). Un puntaje sobre un conjunto incompleto no es
  // el puntaje del Test: se rechaza la auditoría para que el llamador
  // (worker.js) reintente la llamada a Claude.
  const conteoIds = new Map();
  for (const crit of todosLosCriteriosRecibidos) {
    conteoIds.set(crit.id, (conteoIds.get(crit.id) || 0) + 1);
  }
  const idsEsperados        = Object.keys(CRITERIO_A_CATEGORIA);
  const duplicados          = [...conteoIds].filter(([, n]) => n > 1).map(([id]) => id);
  const faltantes           = idsEsperados.filter(id => !conteoIds.has(id));
  const desconocidos        = [...conteoIds.keys()].filter(id => !CRITERIO_A_CATEGORIA[id]).map(String);
  const resultadosInvalidos = todosLosCriteriosRecibidos
    .filter(c => !RESULTADOS_VALIDOS.includes(c.resultado))
    .map(c => `${c.id}=${String(c.resultado)}`);

  if (duplicados.length || faltantes.length || desconocidos.length || resultadosInvalidos.length) {
    const partes = [];
    if (faltantes.length)           partes.push(`faltan ${faltantes.length}: ${faltantes.join(', ')}`);
    if (duplicados.length)          partes.push(`duplicados: ${duplicados.join(', ')}`);
    if (desconocidos.length)        partes.push(`ids no reconocidos: ${desconocidos.join(', ')}`);
    if (resultadosInvalidos.length) partes.push(`resultado inválido: ${resultadosInvalidos.join(', ')}`);
    const err = new Error(
      `[${auditoria_id}] Reporte incompleto o inconsistente (se esperaban ${TOTAL_CRITERIOS_ESPERADO} ` +
      `criterios únicos, llegaron ${todosLosCriteriosRecibidos.length}) — ${partes.join(' | ')}. ` +
      `No se calcula el puntaje sobre un conjunto incompleto; reintentar la llamada a Claude.`
    );
    err.codigo  = 'REPORTE_INCOMPLETO';
    err.detalle = { duplicados, faltantes, desconocidos, resultadosInvalidos };
    throw err;
  }

  const criteriosPorCategoria = {};
  NUMEROS_CATEGORIA.forEach(num => { criteriosPorCategoria[num] = []; });
  for (const crit of todosLosCriteriosRecibidos) {
    criteriosPorCategoria[CRITERIO_A_CATEGORIA[crit.id]].push(crit);
  }

  // Orden interno estable dentro de cada categoría, sin importar el orden
  // en que Claude los haya escrito.
  NUMEROS_CATEGORIA.forEach(num => {
    criteriosPorCategoria[num].sort((a, b) => a.id.localeCompare(b.id));
  });

  const categorias = NUMEROS_CATEGORIA.map(num => ({
    num,
    nombre:    CATEGORIAS_NOMBRES[num],
    criterios: criteriosPorCategoria[num],
  }));

  const todos    = categorias.flatMap(c => c.criterios);
  const siPlenos = todos.filter(c => c.resultado === 'SI').length;
  const siMatiz  = todos.filter(c => c.resultado === 'SI_MATIZ').length;
  const noCount  = todos.filter(c => c.resultado === 'NO').length;
  const naCount  = todos.filter(c => c.resultado === 'NA').length;

  console.log(`\n   ╔══════════════════════════════════════════════════`);
  console.log(`   ║ DIAGNÓSTICO [${auditoria_id}] (salida estructurada)`);
  console.log(`   ╠══════════════════════════════════════════════════`);
  console.log(`   ║ Categorías : ${categorias.length} (se esperan 12)`);
  console.log(`   ║ Criterios  : ${todos.length} (se esperan ${TOTAL_CRITERIOS_ESPERADO})`);
  categorias.forEach(cat => console.log(`   ║   Cat. ${cat.num.padEnd(3)}: ${cat.criterios.length} criterios`));
  console.log(`   ╠──────────────────────────────────────────────────`);
  console.log(`   ║ SÍ plenos  : ${siPlenos}`);
  console.log(`   ║ SÍ con *   : ${siMatiz}`);
  console.log(`   ║ NO         : ${noCount}`);
  console.log(`   ║ N/A        : ${naCount}`);
  console.log(`   ╠──────────────────────────────────────────────────`);
  console.log(`   ║ Alertas    : ${(resultado.alertas || []).length}`);
  console.log(`   ╚══════════════════════════════════════════════════\n`);

  // PONDERACIÓN DEL PUNTAJE
  // — 20 jul 2026: un SÍ con matiz vale medio punto de un SÍ pleno en el
  //   numerador (antes solo contaba en el divisor, sin sumar nada).
  // — 31 jul 2026 (v4.4): cada criterio pesa `pesosCriterios[id]` en vez
  //   de pesar 1 fijo. Si el id no está en el objeto (caso normal mientras
  //   nadie edite nada en /admin/pesos), su peso es 1 — así el resultado
  //   es matemáticamente idéntico al de antes cuando pesosCriterios está
  //   vacío. Los criterios NA no participan (ni sumaban, ni pesaban,
  //   antes tampoco).
  // — 9 ago 2026 (v4.6) — SE ELIMINAN LOS DESCALIFICADORES: entre el 31
  //   jul y hoy existió también un campo "Indispensable" por criterio
  //   (tarjeta roja: un NO ahí forzaba 0% sin importar el resto). Roberto
  //   y Moisés acordaron descartarlo — la calificación de una auditoría
  //   es, de aquí en adelante, siempre y únicamente el promedio ponderado
  //   de abajo. pesosCriterios[id] puede seguir llegando en el formato
  //   enriquecido {peso, descalificador} de esa etapa intermedia (dato ya
  //   guardado en configuracion_doctrinal de auditorías anteriores) — se
  //   sigue leyendo el número de peso con normalidad, el campo
  //   descalificador simplemente ya no se lee ni se usa para nada.
  const PESO_POR_DEFECTO = 1;
  function leerPeso(id) {
    const valor = pesosCriterios ? pesosCriterios[id] : undefined;
    if (valor && typeof valor === 'object') {
      const numero = Number(valor.peso);
      return (valor.peso !== undefined && !Number.isNaN(numero)) ? numero : PESO_POR_DEFECTO;
    }
    const numero = Number(valor);
    return (valor !== undefined && !Number.isNaN(numero)) ? numero : PESO_POR_DEFECTO;
  }

  // — 24 sep 2026 (v4.1.2, punto 51): se elimina la compuerta
  //   `siPlenos > 0`. Un SÍ con matiz ya suma 0,5 al numerador desde el 20
  //   jul, así que una auditoría sin ningún SÍ pleno tiene un puntaje bien
  //   definido; devolver null creaba un salto absurdo (0 SÍ + 10 SÍ* = "sin
  //   total"; 1 SÍ + 27 NO = 1,8 %). Ahora es null solo si no hay ningún
  //   criterio aplicable (denominador 0).
  let numeradorPonderado = 0;
  let denominadorPonderado = 0;
  let aplicables = 0;
  let pesoMin = Infinity;
  let pesoMax = -Infinity;
  todos.forEach(c => {
    if (c.resultado === 'NA') return;
    const peso = leerPeso(c.id);
    aplicables += 1;
    pesoMin = Math.min(pesoMin, peso);
    pesoMax = Math.max(pesoMax, peso);
    denominadorPonderado += peso;
    if (c.resultado === 'SI')            numeradorPonderado += peso * 1;
    else if (c.resultado === 'SI_MATIZ') numeradorPonderado += peso * 0.5;
    // NO suma 0 al numerador, pero sí pesa en el denominador — igual que antes.
  });

  const puntaje = denominadorPonderado > 0
    ? Math.round((numeradorPonderado / denominadorPonderado) * 100)
    : null;

  // v4.1.2 (punto 52): datos para explicar el cálculo en la Ficha, de modo
  // que cualquiera pueda reproducir el número desde los veredictos.
  const calculo = {
    aplicables,
    numerador:     numeradorPonderado,
    denominador:   denominadorPonderado,
    porcentajeExacto: denominadorPonderado > 0 ? (numeradorPonderado / denominadorPonderado) * 100 : null,
    pesoMin:       aplicables > 0 ? pesoMin : null,
    pesoMax:       aplicables > 0 ? pesoMax : null,
    pesosUniformes: aplicables > 0 ? pesoMin === pesoMax : true,
    pesoSiMatiz:   0.5,
  };

  return {
    puntaje, calculo, siPlenos, siMatiz, noCount, naCount,
    resumenEjecutivo: '', puntosClave: [],
    categorias,
    alertas: resultado.alertas || [],
  };
}

// Arma un texto compacto y limpio a partir de los datos ya estructurados,
// para usar como contexto en el llamado de generarResumenEjecutivo(). Ya no
// depende de reporteTexto.slice(0, 6000) — ese corte podía caer a mitad de
// un criterio en un texto narrativo largo.
// v4.1.2 (punto 49): incluye SIEMPRE los 39 criterios. Los N/A van sin
// análisis (solo id y resultado) para ahorrar espacio, y se agregan los
// artículos citados, que el resumen puede reutilizar.
function resumirParaPrompt(datos) {
  return datos.categorias.map(cat =>
    `CATEGORÍA ${cat.num} — ${cat.nombre}\n` +
    cat.criterios.map(c => {
      if (c.resultado === 'NA') return `${c.id} [NA]`;
      const arts = c.articulos ? ` (Arts.: ${c.articulos})` : '';
      return `${c.id} [${c.resultado}]${arts}: ${c.analisis}`;
    }).join('\n')
  ).join('\n\n');
}

// ── Generar resumen ejecutivo + puntos clave con Claude ──────────────────────
// v3.0: formato de texto plano con marcadores, NO JSON — un texto largo con
// saltos de línea dentro de un string JSON es frágil. Esto sigue siendo
// válido en v4.0: aquí SÍ queremos que Claude escriba prosa libre (es un
// resumen para humanos, no datos para parsear), así que no tiene sentido
// forzarlo con Structured Outputs — el problema de fondo que resolvimos hoy
// era específico de los 28 criterios estructurados, no de este texto.

async function generarResumenEjecutivo(datos, metadatos) {
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  const { puntaje, calculo, siPlenos, siMatiz, noCount, naCount, alertas } = datos;
  const totalCriterios = datos.categorias.reduce((acc, c) => acc + c.criterios.length, 0);
  const aplicables     = siPlenos + siMatiz + noCount;
  const { titulo, pais, fecha } = metadatos;

  // v4.1.2 (punto 49): el análisis completo, sin slice(0, 6000). Tope de
  // seguridad de 60.000 caracteres (≈15.000 tokens) con aviso en el log.
  const TOPE_CONTEXTO = 60000;
  let textoCriterios = resumirParaPrompt(datos);
  if (textoCriterios.length > TOPE_CONTEXTO) {
    console.warn(`   ⚠️ generarResumenEjecutivo: contexto de ${textoCriterios.length} caracteres supera el tope de ${TOPE_CONTEXTO}; se recorta el final.`);
    textoCriterios = textoCriterios.slice(0, TOPE_CONTEXTO);
  }

  // v4.1.2 (punto 49): lista explícita de criterios favorables, para que las
  // fortalezas no dependan de que el modelo las encuentre dentro del texto.
  const favorables = datos.categorias
    .flatMap(cat => cat.criterios)
    .filter(c => c.resultado === 'SI' || c.resultado === 'SI_MATIZ')
    .map(c => `${c.id} (${c.resultado === 'SI' ? 'SÍ' : 'SÍ*'})`);

  const prompt = `Eres el redactor institucional de la plataforma Auditoría Cívica Liberal (liberalmente.app), operada por CEDICE y la Fundación Friedrich Naumann. Tu tarea es escribir el RESUMEN EJECUTIVO y los PUNTOS CLAVE del reporte de auditoría de un documento jurídico o de política pública venezolana/latinoamericana.

DATOS DEL ANÁLISIS:
- Documento auditado: ${titulo}${pais ? ` (${pais})` : ''}${fecha ? `, ${fecha}` : ''}
- Alineación con postulados liberales: ${puntaje !== null ? puntaje + '% (promedio ponderado por criterio)' : 'sin total general — ningún criterio aplicable'}
- Criterios aplicables: ${aplicables} de ${totalCriterios} (${naCount} N/A no cuentan en el puntaje): ${siPlenos} SÍ plenos, ${siMatiz} SÍ con reserva, ${noCount} NO
- Criterios con SÍ o SÍ con reserva (las fortalezas deben reflejarse en el resumen): ${favorables.length > 0 ? favorables.join(', ') : 'ninguno'}
${alertas.length > 0 ? `- Alertas principales: ${alertas.map(a => a.titulo).join('; ')}` : ''}

ANÁLISIS COMPLETO POR CRITERIO — los ${totalCriterios} criterios, de la Categoría I a la XII (debes extraer las ideas más importantes de TODAS las categorías, no solo de las primeras):
${textoCriterios}

INSTRUCCIONES:
Responde ÚNICAMENTE con el siguiente formato de texto plano — NO uses JSON, ni backticks, ni markdown. Empieza directamente con "PUNTOS_CLAVE:", sin nada antes:

PUNTOS_CLAVE:
- frase 1
- frase 2
- frase 3

RESUMEN:
párrafo 1

párrafo 2

párrafo 3

Reglas:
- CUANTIFICACIÓN: cuando cites cuántos criterios se cumplen o no, usa siempre "X de ${aplicables} criterios aplicables" (nunca "de ${totalCriterios}" si hay N/A). Los N/A no cuentan ni a favor ni en contra.
- PUNTOS_CLAVE: entre 3 y 5 frases muy breves (máximo 14 palabras cada una), cada una en su propia línea empezando con "- ". Cada una debe aportar un dato o hallazgo distinto — no repitas la misma idea con otras palabras.
- RESUMEN: exactamente 3 párrafos, separados entre sí por una línea completamente en blanco. Sin títulos, sin viñetas, sin asteriscos ni markdown dentro de los párrafos.
  Párrafo 1 (2-3 oraciones): qué es el documento, su alcance y contexto político-jurídico.
  Párrafo 2 (3-4 oraciones): qué encontró el análisis — fortalezas liberales, debilidades y las alertas más graves con criterios específicos.
  Párrafo 3 (2-3 oraciones): valoración final de la alineación con los postulados liberales y recomendación al ciudadano.
- No escribas nada antes de "PUNTOS_CLAVE:" ni nada después del último párrafo del resumen.

Tono: institucional, riguroso, combativo desde la dignidad. Sin eufemismos con el poder. Lenguaje propio del liberalismo clásico (propiedad privada, Estado de derecho, separación de poderes, subsidiariedad).`;

  try {
    const response = await anthropic.messages.create({
      model:      'claude-sonnet-5',
      max_tokens: 1200,
      messages:   [{ role: 'user', content: prompt }],
    });

    const textoRespuesta = response.content
      .filter(b => b.type === 'text')
      .map(b => b.text)
      .join('')
      .trim();

    const matchResumen = textoRespuesta.match(/RESUMEN:\s*([\s\S]*)$/i);
    const resumen = matchResumen ? matchResumen[1].trim() : textoRespuesta;

    const matchBullets = textoRespuesta.match(/PUNTOS_CLAVE:\s*([\s\S]*?)(?=RESUMEN:|$)/i);
    const puntosClave = matchBullets
      ? matchBullets[1]
          .split('\n')
          .map(l => l.replace(/^[\s\-•*]+/, '').trim())
          .filter(Boolean)
          .slice(0, 5)
      : [];

    console.log(`   [generarResumenEjecutivo] Resumen generado (${resumen.length} chars) · ${puntosClave.length} puntos clave`);
    return { puntosClave, resumen };

  } catch (err) {
    console.error(`   [generarResumenEjecutivo] Error llamando a Claude:`, err.message);
    const totalSI    = siPlenos + siMatiz;
    const aplicables = siPlenos + siMatiz + noCount;
    let resumen = puntaje !== null
      ? `El documento obtuvo un ${puntaje}% de alineación con los postulados liberales. `
      : `El documento no registró ningún criterio aplicable, por lo que no se calcula un total general de alineación liberal. `;
    resumen += `De ${aplicables} criterios aplicables: ${totalSI} SÍ (${siPlenos} plenos, ${siMatiz} con reserva)`;
    if (noCount > 0) resumen += `, ${noCount} NO`;
    if (naCount > 0) resumen += `, ${naCount} N/A`;
    resumen += `.`;
    if (alertas.length > 0) resumen += ` Alerta principal: ${alertas[0].titulo}.`;
    return { puntosClave: [], resumen };
  }
}

// ── Generar HTML ─────────────────────────────────────────────────────────────
// Sin cambios respecto a v3.1 salvo el tercer parámetro `disclaimer` (20
// ago 2026) — consume la misma forma de "datos" que devolvía
// parsearReporte(), y normalizarDatosEstructurados() la respeta a
// propósito para no tener que tocar nada de esto.

function generarHTML(datos, metadatos, disclaimer = null) {
  const {
    puntaje: puntajeRaw,
    calculo          = null,
    siPlenos         = 0,
    siMatiz          = 0,
    noCount          = 0,
    naCount          = 0,
    resumenEjecutivo = '',
    puntosClave      = [],
    categorias       = [],
    alertas          = [],
  } = datos;

  const puntaje = puntajeRaw; // puede ser null — se maneja en la Ficha, no se fuerza a 0

  const {
    titulo        = 'Documento auditado',
    subtitulo     = '',
    pais          = '',
    fecha         = '',
    paginas       = '',
    marcaDoctrinal = 'Manual Cívico Liberal — CEDICE / Friedrich Naumann, 2026',
    generadoEl    = new Date().toLocaleDateString('es-VE', { year: 'numeric', month: 'long', day: 'numeric' }),
  } = metadatos;

  const criteriosParseados  = categorias.reduce((acc, cat) => acc + cat.criterios.length, 0);
  const totalCriterios      = criteriosParseados || 39;
  const criteriosDetectados = criteriosParseados > 0;

  // v4.1.2 (punto 52): explicación reproducible del cálculo para la Ficha y
  // la leyenda. Formato numérico es-VE (coma decimal) a mano para no depender
  // de los datos de localización del runtime.
  const fmtNum = n => String(Math.round(n * 100) / 100).replace('.', ',');
  const textoPesos = (calculo && calculo.aplicables > 0)
    ? (calculo.pesosUniformes
        ? 'Todos los criterios pesan lo mismo.'
        : `Cada criterio pesa entre ${fmtNum(calculo.pesoMin)} y ${fmtNum(calculo.pesoMax)} puntos, según el Test de Libertad vigente.`)
    : '';
  const textoCalculo = (calculo && calculo.denominador > 0)
    ? `Promedio ponderado por criterio: SÍ suma 1, SÍ con matiz suma ${fmtNum(calculo.pesoSiMatiz)}, NO suma 0 y los N/A no cuentan. ${textoPesos} ` +
      `Resultado: ${fmtNum(calculo.numerador)} de ${fmtNum(calculo.denominador)} puntos ponderados posibles = ${fmtNum(calculo.porcentajeExacto)}%` +
      `${puntaje !== null && Math.round(calculo.porcentajeExacto) !== calculo.porcentajeExacto ? ` (se muestra redondeado a ${puntaje}%)` : ''}.`
    : '';
  const textoAplicables = (calculo && naCount > 0)
    ? ` (${calculo.aplicables} aplicables a este documento, ${naCount} N/A)`
    : '';

  const desgloseFicha = criteriosDetectados
    ? ` · ${siPlenos} SÍ plenos · ${siMatiz} SÍ con matiz · ${noCount} NO${naCount > 0 ? ` · ${naCount} N/A` : ''}`
    : '';

  const tallyPorCategoria = categorias.map(cat => ({
    num:     cat.num,
    nombre:  cat.nombre,
    si:      cat.criterios.filter(c => c.resultado === 'SI').length,
    siMatiz: cat.criterios.filter(c => c.resultado === 'SI_MATIZ').length,
    no:      cat.criterios.filter(c => c.resultado === 'NO').length,
    na:      cat.criterios.filter(c => c.resultado === 'NA').length,
    total:   cat.criterios.length,
  }));

  const puntosClaveHTML = (puntosClave && puntosClave.length > 0)
    ? `<ul class="puntos-clave">${puntosClave.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`
    : '';

  const resumenHTML = resumenEjecutivo
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${conNotaComadreja(p)}</p>`)
    .join('');

  // v3.4: reemplaza la leyenda de 4 niveles de riesgo por el número de
  // alineación (o solo el desglose si no hay ningún criterio aplicable; ver
  // v4.1.2, punto 51 — antes era "si no hay ningún SÍ pleno"). El link al
  // Manual sigue siendo fijo (no depende de la frase "efecto comadreja").
  const htmlAlineacion = criteriosDetectados ? `
<div class="alineacion-bloque">
  ${puntaje !== null ? `
  <span class="alineacion-numero">${puntaje}%</span>
  <span class="alineacion-label">de alineación con postulados liberales</span>` : ''}
</div>
<div class="alineacion-desglose">
  <span class="alineacion-badge si">${siPlenos} SÍ</span>
  <span class="alineacion-badge si-matiz">${siMatiz} SÍ*</span>
  <span class="alineacion-badge no">${noCount} NO</span>
  <span class="alineacion-badge na">${naCount} N/A</span>
</div>
<div class="nota-final-texto" style="margin-top:10px;">Consulta el <a href="${URL_MANUAL}" class="nota-doctrinal">Manual de Liberalismo completo</a> para el marco doctrinal detrás de este Test.</div>` : '';

  const filasTabla = tallyPorCategoria.map(t => `
      <tr>
        <td>CAT. ${esc(t.num)} — ${esc(t.nombre)}</td>
        <td>${t.si}</td>
        <td>${t.siMatiz}</td>
        <td>${t.no}</td>
        <td>${t.na}</td>
        <td>${t.total}</td>
      </tr>`).join('');

  const filaTotalTabla = `
      <tr>
        <td>Total general</td>
        <td>${siPlenos}</td>
        <td>${siMatiz}</td>
        <td>${noCount}</td>
        <td>${naCount}</td>
        <td>${totalCriterios}</td>
      </tr>`;

  const htmlResumenCompacto = criteriosDetectados ? `
<div class="resumen-portada-bloque">
  ${htmlAlineacion}
  <table class="resumen-categorias-tabla resumen-categorias-tabla--compacta">
    <thead>
      <tr><th>Categoría</th><th>SÍ</th><th>SÍ*</th><th>NO</th><th>N/A</th><th>Total</th></tr>
    </thead>
    <tbody>${filasTabla}</tbody>
    <tfoot>${filaTotalTabla}</tfoot>
  </table>
</div>` : '';

  // 20 ago 2026: disclaimer de portada — texto de Roberto, guardado en
  // prompts_productos (clave "disclaimer_reporte"), inyectado literal, sin
  // pasar por Claude. Si esa clave todavía no existe, llega null y no se
  // muestra nada — no bloquea la generación del reporte.
  const disclaimerHTML = disclaimer
    ? `<div class="portada-disclaimer">${esc(disclaimer)}</div>`
    : '';

  // 27 ago 2026 (naming): la etiqueta de portada decía "Reporte de
  // Auditoría · Test de Libertad · Generado el ...". Con el nombre nuevo
  // del producto ("Auditoría"), esa frase quedaría "Auditoría de
  // Auditoría" al sustituir la palabra sin más — se simplifica a
  // "Auditoría · Test de Libertad · ..." en vez de eso.
  const htmlPortada = `
<div class="portada">
  <div class="portada-cinta"></div>
  <div class="portada-header">
    <div class="portada-logo"><strong>Liberal</strong><span>mente</span></div>
    <div class="portada-meta-header">
      Auditoría Cívica Liberal<br>
      liberalmente.app · CEDICE / Fundación Friedrich Naumann
    </div>
  </div>
  <div class="portada-body">
    <div class="portada-etiqueta">Auditoría · Test de Libertad · Generado el ${esc(generadoEl)}</div>
    <h1 class="portada-titulo">${esc(titulo)}</h1>
    <div class="portada-subtitulo">${esc(subtitulo || [pais, fecha].filter(Boolean).join(' · '))}</div>
    ${puntosClaveHTML}
    ${htmlResumenCompacto}
  </div>
  ${disclaimerHTML}
</div>`;

  const htmlResumen = `
<div class="resumen-bloque">
  <div class="seccion-cabecera">
    <div class="seccion-label">Resumen ejecutivo</div>
    <div class="seccion-referencia">liberalmente.app</div>
  </div>
  <div class="seccion-titulo-principal">Resumen Ejecutivo</div>
  <div class="resumen-texto">
    ${resumenHTML || '<p>Ver análisis completo en las páginas siguientes.</p>'}
  </div>
</div>`;

  const htmlCategorias = categorias.map((cat, idxCat) => {
    const critHTML = cat.criterios.map(crit => `
  <div class="criterio">
    <div class="criterio-header">
      <span class="criterio-codigo">${esc(crit.id)}</span>
      <span class="criterio-pregunta">${esc(crit.pregunta || '')}</span>
      ${badgeResultado(crit.resultado)}
    </div>
    ${crit.analisis ? `<div class="criterio-analisis">${conNotaComadreja(crit.analisis)}</div>` : ''}
  </div>`).join('');

    // 27 ago 2026 (naming): el título de esta sección decía "Reporte de
    // Auditoría Cívica Liberal: Análisis por Criterio del Test de
    // Libertad" — "Reporte de" + "Auditoría Cívica Liberal" (el nombre
    // del proyecto) sonaba a "Auditoría de Auditoría Cívica Liberal" con
    // el nombre nuevo. Se simplifica manteniendo el mismo contenido
    // informativo, sin la ambigüedad.
    const cabecera = idxCat === 0 ? `
  <div class="seccion-cabecera">
    <div class="seccion-label">Análisis por criterio</div>
    <div class="seccion-referencia">Test de Libertad — ${totalCriterios} criterios · 12 categorías</div>
  </div>
  <div class="seccion-titulo-principal">
    Auditoría: Análisis por Criterio del Test de Libertad
  </div>
  <div class="leyenda-resultados">
    <div class="leyenda-titulo">Cómo leer los resultados</div>
    <div class="leyenda-item">
      <span class="criterio-resultado si">✓ SÍ</span>
      <span>El criterio se cumple plenamente — cuenta a favor del puntaje de alineación liberal.</span>
    </div>
    <div class="leyenda-item">
      <span class="criterio-resultado si-matiz">! SÍ*</span>
      <span>Se cumple con reservas o matices — cuenta a favor, con salvedades señaladas en el análisis.</span>
    </div>
    <div class="leyenda-item">
      <span class="criterio-resultado no">✗ NO</span>
      <span>El criterio no se cumple — resta del puntaje de alineación liberal.</span>
    </div>
    ${textoCalculo ? `<div class="leyenda-item">
      <span>El puntaje es un promedio ponderado: no todos los criterios pesan igual y los N/A no cuentan. El detalle del cálculo está en la Ficha del documento, al final.</span>
    </div>` : ''}
  </div>` : '';

    return `
<div class="categoria-bloque${idxCat === 0 ? ' categoria-bloque-primera' : ''}">
  ${cabecera}
  <div class="categoria-titulo">
    <span class="categoria-num-roman">CAT. ${esc(cat.num)}</span>
    ${esc(cat.nombre)}
  </div>
  ${critHTML}
</div>`;
  }).join('\n');

  let htmlAlertas = '';
  if (alertas.length > 0) {
    const alertasHTML = alertas.map((alerta, i) => {
      const col = colorAlerta(alerta.gravedad);
      const criteriosHTML = (alerta.criterios || [])
        .map(c => `<span class="alerta-c-tag">${esc(c)}</span>`).join('');

      return `
  <div class="alerta">
    <div class="alerta-header" style="background:${col.fondo}; border-bottom-color:${col.borde}">
      <span class="alerta-num">Alerta ${i + 1}</span>
      <span class="alerta-titulo-texto">${esc(alerta.titulo)}</span>
      <span class="alerta-gravedad" style="background:${col.badge}">${esc(alerta.gravedad)}</span>
    </div>
    <div class="alerta-cuerpo">
      ${conNotaComadreja(alerta.descripcion)}
      ${criteriosHTML ? `<div class="alerta-criterios">${criteriosHTML}</div>` : ''}
    </div>
  </div>`;
    }).join('');

    htmlAlertas = `
<div class="alertas-bloque">
  <div class="seccion-cabecera">
    <div class="seccion-label">Alertas principales</div>
    <div class="seccion-referencia">liberalmente.app</div>
  </div>
  <div class="alertas-titulo">Alertas Principales</div>
  ${alertasHTML}
</div>`;
  }

  // v3.0: link al Manual también en la Ficha (siempre se renderiza, sin
  // condición) — segundo lugar garantizado además de la leyenda de riesgo.
  const htmlFicha = `
<div class="ficha-bloque">
  <div class="seccion-cabecera">
    <div class="seccion-label">Ficha del documento</div>
    <div class="seccion-referencia">liberalmente.app</div>
  </div>
  <div class="seccion-titulo-principal">Ficha del Documento Auditado</div>
  <table class="ficha-tabla">
    <tr><td>Título</td><td>${esc(titulo)}</td></tr>
    ${subtitulo ? `<tr><td>Subtítulo</td><td>${esc(subtitulo)}</td></tr>` : ''}
    ${pais      ? `<tr><td>País</td><td>${esc(pais)}</td></tr>` : ''}
    ${fecha     ? `<tr><td>Fecha del documento</td><td>${esc(fecha)}</td></tr>` : ''}
    ${paginas   ? `<tr><td>Extensión analizada</td><td>${esc(paginas)}</td></tr>` : ''}
    <tr><td>Marco doctrinal</td><td><a href="${URL_MANUAL}" class="nota-doctrinal">${esc(marcaDoctrinal)}</a></td></tr>
    <tr><td>Auditor</td><td>Auditor Cívico Liberal — liberalmente.app</td></tr>
    <tr><td>Generado el</td><td>${esc(generadoEl)}</td></tr>
    <tr><td>Criterios aplicados</td><td>${totalCriterios} criterios en 12 categorías del Test de Libertad${textoAplicables}</td></tr>
    ${textoCalculo ? `<tr><td>Cálculo del puntaje</td><td>${esc(textoCalculo)}</td></tr>` : ''}
    <tr>
      <td>Resultado</td>
      <td>
        ${puntaje !== null ? `${puntaje}% de alineación con postulados liberales` : 'Sin total general'}${desgloseFicha}
      </td>
    </tr>
  </table>
</div>`;

  // 27 ago 2026 (naming): <title> del documento — "Reporte de Auditoría —
  // X" pasa a "Auditoría — X", mismo criterio que la etiqueta de portada.
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=794">
  <title>Auditoría — ${esc(titulo)}</title>
  <style>${CSS}</style>
</head>
<body>
${htmlPortada}
${htmlResumen}
${htmlCategorias}
${htmlFicha}
${htmlAlertas}
</body>
</html>`;
}

// ── Mapa global de HTMLs temporales ─────────────────────────────────────────
const _htmlsTemporales = new Map();

function registrarRutaHTMLTemporal(app) {
  app.get('/reporte-temp/:id', (req, res) => {
    const html = _htmlsTemporales.get(req.params.id);
    if (!html) return res.status(404).send('No encontrado');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });
}

// ── Conversión HTML → PDF vía CloudConvert ───────────────────────────────────
// Sin cambios respecto a v3.1.

async function convertirHTMLaPDF(rutaHTML, rutaPDF, auditoria_id) {
  const CLOUDCONVERT_API_KEY = process.env.CLOUDCONVERT_API_KEY;
  if (!CLOUDCONVERT_API_KEY) throw new Error('Falta la variable de entorno CLOUDCONVERT_API_KEY');

  const WORKER_URL = process.env.WORKER_URL || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : 'https://acl-worker-production.up.railway.app');
  const htmlContent = fs.readFileSync(rutaHTML, 'utf8');

  _htmlsTemporales.set(auditoria_id, htmlContent);
  const urlTemporal = `${WORKER_URL}/reporte-temp/${auditoria_id}`;
  console.log(`   [${auditoria_id}] HTML disponible en: ${urlTemporal}`);

  try {
    console.log(`   [${auditoria_id}] Creando job en CloudConvert...`);
    const jobRes = await fetch('https://api.cloudconvert.com/v2/jobs', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${CLOUDCONVERT_API_KEY}`,
        'Content-Type':  'application/json',
      },
      body: JSON.stringify({
        tasks: {
          'import-html': {
            operation: 'import/url',
            url:       urlTemporal,
            filename:  'reporte.html',
          },
          'convert-to-pdf': {
            operation:        'convert',
            input:            'import-html',
            input_format:     'html',
            output_format:    'pdf',
            engine:           'chrome',
            print_background: true,
            css_page_size:    true,
            margin_top:       0,
            margin_right:     0,
            margin_bottom:    0,
            margin_left:      0,
            screen_width:     794,
            wait_until:       'networkidle0',
            wait_time:        1500,
          },
          'export-pdf': {
            operation: 'export/url',
            input:     'convert-to-pdf',
          },
        },
      }),
    });

    if (!jobRes.ok) {
      const err = await jobRes.text();
      throw new Error(`CloudConvert error creando job: ${err}`);
    }

    const job   = await jobRes.json();
    const jobId = job.data.id;
    console.log(`   [${auditoria_id}] Job creado: ${jobId}`);

    console.log(`   [${auditoria_id}] Esperando conversión...`);
    const inicio    = Date.now();
    const MAX_ESPERA = 180_000;
    const INTERVALO  =   3_000;
    let exportTask   = null;

    while (Date.now() - inicio < MAX_ESPERA) {
      await new Promise(r => setTimeout(r, INTERVALO));

      const statusRes  = await fetch(`https://api.cloudconvert.com/v2/jobs/${jobId}`, {
        headers: { 'Authorization': `Bearer ${CLOUDCONVERT_API_KEY}` },
      });
      const statusData = await statusRes.json();
      const estado     = statusData.data.status;
      console.log(`   [${auditoria_id}] Estado: ${estado}`);

      if (estado === 'finished') {
        exportTask = statusData.data.tasks.find(t => t.name === 'export-pdf');
        break;
      }
      if (estado === 'error') {
        const fallida = statusData.data.tasks.find(t => t.status === 'error');
        throw new Error(`CloudConvert error en conversión: ${fallida?.message || 'Error desconocido'}`);
      }
    }

    if (!exportTask?.result?.files?.[0]?.url) {
      throw new Error('CloudConvert: timeout o no se encontró el PDF exportado');
    }

    console.log(`   [${auditoria_id}] Descargando PDF...`);
    const pdfUrl = exportTask.result.files[0].url;
    const pdfRes = await fetch(pdfUrl);
    if (!pdfRes.ok) throw new Error(`Error descargando PDF: ${pdfRes.status}`);

    const buffer = Buffer.from(await pdfRes.arrayBuffer());
    fs.writeFileSync(rutaPDF, buffer);
    console.log(`   [${auditoria_id}] ✅ PDF descargado (${Math.round(buffer.length / 1024)} KB)`);

  } finally {
    _htmlsTemporales.delete(auditoria_id);
    console.log(`   [${auditoria_id}] HTML temporal eliminado de memoria`);
  }
}

// ── Función principal exportada ──────────────────────────────────────────────
// v4.4 (31 jul 2026): quinto parámetro opcional `pesosCriterios`, pasado
// tal cual a normalizarDatosEstructurados(). worker.js lo obtiene de
// configuracion_doctrinal.pesos_criterios antes de llamar esta función.
// v4.1 (20 ago 2026): sexto parámetro opcional `disclaimer`, pasado tal
// cual a generarHTML(). worker.js lo obtiene de prompts_productos (clave
// "disclaimer_reporte") antes de llamar esta función.

async function generarReportePDF(reporteJSON, metadatos, rutaSalida, auditoria_id, pesosCriterios = {}, disclaimer = null) {
  console.log(`\n   ▶ [${auditoria_id}] INICIO generarReportePDF v4.1 (disclaimer de portada)`);

  console.log(`   [${auditoria_id}] Paso 1: Normalizando datos estructurados...`);
  const datos = normalizarDatosEstructurados(reporteJSON, auditoria_id, pesosCriterios);

  console.log(`   [${auditoria_id}] Paso 2: Generando resumen ejecutivo y puntos clave con Claude...`);
  const { puntosClave, resumen } = await generarResumenEjecutivo(datos, metadatos);
  datos.resumenEjecutivo = resumen;
  datos.puntosClave      = puntosClave;

  console.log(`   [${auditoria_id}] Paso 3: Generando HTML...`);
  const html     = generarHTML(datos, metadatos, disclaimer);
  const rutaHTML = rutaSalida.replace('.pdf', '.html');
  fs.writeFileSync(rutaHTML, html, 'utf8');
  console.log(`   [${auditoria_id}] HTML generado (${Math.round(html.length / 1024)} KB)`);

  console.log(`   [${auditoria_id}] Paso 4: Convirtiendo a PDF...`);
  try {
    await convertirHTMLaPDF(rutaHTML, rutaSalida, auditoria_id);
  } finally {
    if (fs.existsSync(rutaHTML)) fs.unlinkSync(rutaHTML);
  }

  console.log(`   ✅ [${auditoria_id}] generarReportePDF completado`);
  return datos;
}

module.exports = {
  generarReportePDF,
  normalizarDatosEstructurados,
  generarResumenEjecutivo, // v4.1.2: exportada para poder probar el prompt
  generarHTML,
  registrarRutaHTMLTemporal,
  SCHEMA_ANALISIS_AUDITORIA,
  CRITERIO_A_CATEGORIA,
  CATEGORIAS_NOMBRES,
};