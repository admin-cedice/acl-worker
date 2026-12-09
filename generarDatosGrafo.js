// generarDatosGrafo.js — ACL Worker
// Umbusk LLC · Auditoría Cívica Liberal
//
// v8 (dic 2026) — SOPORTE PARA PROSA CORRIDA (ENSAYOS, DISCURSOS Y ARTÍCULOS
// DE OPINIÓN) + ETIQUETAS CORTAS INTELIGENTES:
// (1) REGLA 1 y SCHEMA_GRAFO ahora contemplan tres niveles de estructura:
//     artículos numerados ("Art. N"), subdivisiones explícitas ("Eje N",
//     "Capítulo N", "Sección N") y textos en prosa continua sin secciones
//     formales (columnas de opinión, ensayos, discursos), de los cuales
//     extrae sus tesis o propuestas sustantivas ("Tesis 1", "Propuesta 1",
//     etc.) sin inventar posturas ajenas al autor.
// (2) INSTRUCCION_PROSA_CONTINUA se anexa también cuando existe un prompt
//     personalizado en prompts_productos ("mapa_articulos") que aún no
//     mencione cómo tratar prosa sin secciones.
// (3) etiquetaCortaComponente() conserva el número en "Tesis 1", "Prop. 2",
//     "Eje 3", "Cap. II", en vez de truncar a 6 caracteres ("Propue").

'use strict';

const Anthropic = require('./clienteIA');

// ── SUPERADO (28 jul 2026) — normalizarComponentes() ─────────────────────
const PATRON_ARTICULO  = /^art[íi]culo\s+(\d+)\s*[°ºo]?\s*(\(\s*disposici[oó]n(?:es)?\s+(finales?|transitorias?)[^)]*\))?\s*$/i;
const PATRON_PARAGRAFO = /^par[áa]grafo\s+\S+\s+del\s+art[íi]culo\s+(\d+)\s*[°ºo]?\s*$/i;

function normalizarComponentes(articulosCrudo) {
  if (!articulosCrudo || !articulosCrudo.trim()) return [];
  return articulosCrudo
    .split(';')
    .map(pieza => pieza.trim())
    .filter(Boolean)
    .map(pieza => {
      const matchArticulo = PATRON_ARTICULO.exec(pieza);
      if (matchArticulo) {
        const numero = matchArticulo[1];
        const tipoSeccion = matchArticulo[3];
        const seccion = tipoSeccion
          ? (/^finales?/i.test(tipoSeccion) ? ' (Disposiciones Finales)' : ' (Disposiciones Transitorias)')
          : '';
        return `Art. ${numero}${seccion}`;
      }
      const matchParagrafo = PATRON_PARAGRAFO.exec(pieza);
      if (matchParagrafo) return `Art. ${matchParagrafo[1]}`;
      return null;
    })
    .filter(Boolean)
    .filter((valor, i, arr) => arr.indexOf(valor) === i);
}

// ── En uso — etiqueta corta para los nodos del grafo ─────────────────────
function etiquetaCortaComponente(componente) {
  if (!componente) return '';
  const limpio = String(componente).trim();
  const m = /^Art\.\s+(\d+)(?:\s+\(Disposiciones (Transitorias|Finales)\))?$/i.exec(limpio);
  if (m) {
    const numero = m[1].padStart(2, '0');
    const suf = m[2] ? (m[2].toLowerCase().startsWith('transitoria') ? 'T' : 'F') : '';
    return `A-${numero}${suf}`;
  }
  const prefijo = limpio.split(/\s*[-–—:]\s*/)[0].trim();
  const abreviado = prefijo
    .replace(/^Propuesta\s+/i, 'Prop. ')
    .replace(/^Planteamiento\s+/i, 'Plant. ')
    .replace(/^Cap[ií]tulo\s+/i, 'Cap. ')
    .replace(/^Secci[oó]n\s+/i, 'Sec. ')
    .replace(/^Programa\s+/i, 'Prog. ');
  if (abreviado.length <= 12) return abreviado;
  return abreviado.slice(0, 11).trim() + '…';
}

function extraerTextoRespuestaLocal(response) {
  const bloqueTexto = response.content.find(b => b.type === 'text');
  if (!bloqueTexto) {
    throw new Error('generarDatosGrafo: la respuesta del modelo no incluyó ningún bloque de texto');
  }
  return bloqueTexto.text;
}

const SCHEMA_GRAFO = {
  type: 'object',
  properties: {
    articulos: {
      type: 'array',
      description: 'Cada componente real de ESTE documento: artículo/disposición si es texto articulado; eje, capítulo, programa o sección si usa subdivisiones no articuladas; o cada tesis/propuesta principal ("Tesis 1", "Propuesta 1", etc.) si es un texto en prosa continua como un discurso, ensayo o artículo de opinión. Nunca vacío.',
      items: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'Identificador corto del componente: "Art. N" para artículos numerados; el nombre real abreviado para ejes/capítulos/programas (ej. "Eje 3 - Educación"); o "Tesis N" / "Propuesta N" (ej. "Tesis 1", "Propuesta 2") cuando el documento sea prosa corrida sin secciones numeradas.',
          },
          titulo: {
            type: 'string',
            description: 'Título corto (6-12 palabras) que resuma en lenguaje llano qué establece o propone este componente según el texto real del documento. Si accion no es "ninguna", indícalo explícitamente.',
          },
          accion: {
            type: 'string',
            enum: ['modifica', 'suprime', 'agrega', 'ninguna'],
            description: '"modifica", "suprime" o "agrega" solo si es una reforma legal; "ninguna" en cualquier otro documento (programas, planes, discursos, artículos de opinión o leyes nuevas).',
          },
          articulo_referido: {
            type: 'string',
            description: 'Si accion es "modifica" o "suprime", el número del artículo de la ley vigente afectado. Cadena vacía en cualquier otro caso.',
          },
        },
        required: ['id', 'titulo', 'accion', 'articulo_referido'],
        additionalProperties: false,
      },
    },
    citas: {
      type: 'array',
      description: 'Para cada criterio de la lista dada, cuáles componentes de "articulos" lo respaldan.',
      items: {
        type: 'object',
        properties: {
          criterio_id: { type: 'string', description: 'Exactamente como se dio en la lista de criterios, ej. "C-04".' },
          articulos_citados: {
            type: 'array',
            items: { type: 'string' },
            description: 'Ids exactos de la lista "articulos" de arriba vinculados a este criterio. Arreglo vacío si el criterio es NA o no se vincula a ningún componente.',
          },
        },
        required: ['criterio_id', 'articulos_citados'],
        additionalProperties: false,
      },
    },
  },
  required: ['articulos', 'citas'],
  additionalProperties: false,
};

const PROMPT_GRAFO_RESPALDO = `Eres un asistente que prepara los datos de un grafo visual para una auditoría cívica liberal (liberalmente.app). Tu tarea tiene dos partes: identificar los componentes reales de ESTE documento que fueron evaluados en el análisis, y mapear qué criterios se vinculan con cada uno.

REGLA 1 — Qué es un componente de este documento (según su formato):
- CASO A — Documento articulado (leyes, decretos, reglamentos, ordenanzas): el componente es el artículo o la disposición (Final o Transitoria) del propio documento. Usa como id "Art. N" (ej. "Art. 7"), o "Art. N (Disposiciones Finales)" / "Art. N (Disposiciones Transitorias)" cuando pertenezca a esas secciones.
- CASO B — Documento con secciones o ejes explícitos sin artículos (programas de gobierno, planes, políticas públicas): el componente es esa unidad tal como el documento la nombra — ej. "Eje 3 - Educación para igualdad de oportunidades", "Programa de gas domiciliario", "Sección 2.1". Usa ese nombre abreviado (máx. ~8 palabras) como id.
- CASO C — Prosa continua sin artículos ni secciones formales (artículos de opinión, ensayos, discursos, comunicados, manifiestos): extrae entre 3 y 8 tesis, propuestas o planteamientos centrales que el autor formula realmente en el texto, siguiendo su orden de aparición. Asígnales ids claros y numerados: usa "Propuesta 1", "Propuesta 2"... cuando el autor sugiera medidas o políticas concretas, o "Tesis 1", "Tesis 2"... cuando formule diagnósticos o posturas doctrinarias, y resume en "titulo" (6 a 12 palabras) qué sostiene exactamente cada una, sin exagerar ni atribuirle ideas que no estén en el texto.
Nunca respondas con una lista vacía y nunca fuerces "Art. N" sobre documentos de los casos B o C.

REGLA 2 — Qué NO es un componente:
- La Exposición de Motivos o preámbulo de una ley articulada.
- Citas a leyes, artículos o instrumentos externos mencionados solo como referencia (ej. "artículo 82 de la Constitución").

REGLA 3 — Numerales: si en una ley se menciona un numeral de un artículo, el nodo sigue siendo el artículo padre completo ("Art. N").

REGLA 4 — Leyes de reforma: si el documento reforma una ley vigente, el id es SIEMPRE el artículo DE ESTE documento de reforma, y el artículo reformado va en "articulo_referido" con su "accion" correspondiente. Si no es reforma legal (incluidos los casos B y C), usa accion "ninguna" y articulo_referido "".

Luego, para cada criterio evaluado en la lista de abajo (especialmente los calificados como SI, SI_MATIZ o NO), indica cuáles componentes de los que identificaste arriba lo respaldan o motivan, usando exactamente los mismos ids.`;

const INSTRUCCION_PROSA_ADICIONAL = `

REGLA COMPLEMENTARIA PARA PROSA SIN SECCIONES (ensayos, discursos, columnas o artículos de opinión):
Si el documento está escrito en prosa corrida y no tiene artículos numerados ni ejes/capítulos explícitos, NO devuelvas un único nodo genérico con el título del documento: identifica entre 3 y 8 tesis o propuestas principales formuladas por el autor en el texto, nómbralas con ids cortos numerados ("Tesis 1", "Tesis 2"... o "Propuesta 1", "Propuesta 2"...), resume fielmente cada una en su campo "titulo" (6 a 12 palabras), y enlázalas en "citas" con cada criterio del Test de Libertad cuyo veredicto se apoye en esa idea o párrafo del texto.`;

async function generarGrafoConClaude(textoPDF, datos, auditoria_id = 'N/A', promptPersonalizado = null) {
  const criterios = datos.categorias.flatMap(cat => cat.criterios);

  // Pasamos tanto la cita cruda como un extracto breve del análisis de cada criterio
  // aplicable, para que en textos sin artículos (prosa/opinión) el modelo sepa con
  // precisión qué tesis respaldó cada veredicto.
  const citasCrudas = criterios
    .map(c => {
      const ref = (c.articulos || '').trim();
      const resumenAnalisis = c.resultado !== 'NA' && c.analisis
        ? ` | Resultado: ${c.resultado} | Extracto: ${String(c.analisis).slice(0, 220).replace(/\s+/g, ' ')}`
        : ` | Resultado: ${c.resultado}`;
      return `${c.id}: citas="${ref}"${resumenAnalisis}`;
    })
    .join('\n');

  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

  let promptBase = PROMPT_GRAFO_RESPALDO;
  if (promptPersonalizado && promptPersonalizado.trim()) {
    promptBase = promptPersonalizado.trim();
    if (!/Tesis\s+1/i.test(promptBase)) {
      promptBase += INSTRUCCION_PROSA_ADICIONAL;
    }
  }

  const prompt = `${promptBase}

TEXTO COMPLETO DEL DOCUMENTO:
${textoPDF}

CRITERIOS EVALUADOS EN EL REPORTE (con sus citas y extractos):
${citasCrudas}`;

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-5',
    max_tokens: 32000,
    messages: [{ role: 'user', content: prompt }],
    output_config: {
      format: { type: 'json_schema', schema: SCHEMA_GRAFO },
    },
  });

  if (response.stop_reason === 'max_tokens') {
    throw new Error(`generarGrafoConClaude [${auditoria_id}]: respuesta cortada por max_tokens (32000) — subir el límite.`);
  }
  if (response.stop_reason === 'refusal') {
    throw new Error(`generarGrafoConClaude [${auditoria_id}]: el modelo rehusó generar el grafo (stop_reason: refusal).`);
  }

  const textoRespuesta = extraerTextoRespuestaLocal(response);
  const resultado = JSON.parse(textoRespuesta);

  const idsConCita = new Set(resultado.citas.map(c => c.criterio_id));
  const faltantes = criterios.map(c => c.id).filter(id => !idsConCita.has(id));
  if (faltantes.length > 0) {
    console.warn(`   ⚠️ [${auditoria_id}] generarGrafoConClaude: faltó mapeo de citas para: ${faltantes.join(', ')} (quedarán sin artículos citados)`);
  }

  return resultado;
}

function pesoDeCriterio(criterioId, pesosCriterios) {
  const valor = pesosCriterios ? pesosCriterios[criterioId] : undefined;
  if (valor && typeof valor === 'object') {
    const numero = Number(valor.peso);
    return (valor.peso !== undefined && !Number.isNaN(numero)) ? numero : 1;
  }
  const numero = Number(valor);
  return (valor !== undefined && !Number.isNaN(numero)) ? numero : 1;
}

function calcularDatosGrafo(datos, analisisGrafo = { articulos: [], citas: [] }, auditoria_id = 'N/A', pesosCriterios = {}) {
  const criterios = datos.categorias.flatMap(cat => cat.criterios);
  const nodos = [];
  const enlaces = [];

  criterios.forEach(c => {
    nodos.push({
      id: c.id,
      tipo: 'criterio',
      resultado: c.resultado,
      pregunta: c.pregunta,
      analisis: c.analisis,
      peso: pesoDeCriterio(c.id, pesosCriterios),
    });
  });

  const idsArticulos = new Set();
  (analisisGrafo.articulos || []).forEach(a => {
    idsArticulos.add(a.id);
    nodos.push({
      id: a.id,
      tipo: 'articulo',
      etiquetaCorta: etiquetaCortaComponente(a.id),
      titulo: a.titulo || null,
      accion: a.accion || 'ninguna',
      articulo_referido: a.articulo_referido || '',
    });
  });

  const resultadoPorCriterio = {};
  criterios.forEach(c => { resultadoPorCriterio[c.id] = c.resultado; });

  (analisisGrafo.citas || []).forEach(cita => {
    (cita.articulos_citados || []).forEach(articuloId => {
      if (!idsArticulos.has(articuloId)) {
        console.warn(`   ⚠️ [${auditoria_id}] calcularDatosGrafo: "${cita.criterio_id}" cita "${articuloId}", que no está en la lista de componentes identificados — se omite el enlace.`);
        return;
      }
      enlaces.push({
        origen: articuloId,
        destino: cita.criterio_id,
        resultado: resultadoPorCriterio[cita.criterio_id] || 'NA',
      });
    });
  });

  return { nodos, enlaces };
}

const HORIZONTE_POR_RESULTADO = {
  'NO': 'en_contra',
  'SI_MATIZ': 'neutral',
  'SI': 'a_favor',
};

function calcularResumenHorizontes(enlaces, pesosCriterios = {}) {
  const grupos = { en_contra: [], neutral: [], a_favor: [] };

  enlaces.forEach(enlace => {
    const horizonte = HORIZONTE_POR_RESULTADO[enlace.resultado];
    if (!horizonte) return;
    grupos[horizonte].push(enlace);
  });

  const pesoDeLista = lista => lista.reduce((acc, e) => acc + pesoDeCriterio(e.destino, pesosCriterios), 0);
  const pesoTotal = pesoDeLista(grupos.en_contra) + pesoDeLista(grupos.neutral) + pesoDeLista(grupos.a_favor);

  const conPorcentaje = lista => {
    const peso = pesoDeLista(lista);
    return {
      cantidad: lista.length,
      peso,
      porcentaje: pesoTotal > 0 ? Math.round((peso / pesoTotal) * 100) : 0,
    };
  };

  return {
    total: pesoTotal,
    en_contra: conPorcentaje(grupos.en_contra),
    neutral: conPorcentaje(grupos.neutral),
    a_favor: conPorcentaje(grupos.a_favor),
  };
}

module.exports = {
  etiquetaCortaComponente,
  generarGrafoConClaude,
  calcularDatosGrafo,
  calcularResumenHorizontes,
};