# Best Match Book

Aplicación de búsqueda semántica de libros. Describe el tipo de libro que quieres ("novela de misterio, secretos familiares y llena de giros") y obtén las mejores coincidencias desde una base de datos vectorial construida a partir de reseñas de Goodreads.

## Cómo funciona

```
┌──────────────┐  POST /query   ┌──────────────────────────┐  top-K  ┌───────────────┐
│  index.html  │ ─────────────▶ │    Cloudflare Worker     │ ──────▶ │   Pinecone    │
│  (frontend)  │ ◀───────────── │        worker.js         │ ◀────── │ índice:"libros"│
└──────────────┘  JSON matches  │ genera el embedding de   │         └──────▲────────┘
                                │ la consulta (bge-m3)     │                │ upsert
                                └──────────────────────────┘     ┌──────────┴───────────┐
                                                                 │  Jupyter notebook    │
                                                                 │  1. Scraper Goodreads│
                                                                 │  2. Embedder bge-m3  │
                                                                 └──────────────────────┘
```

1. **Scraper:** recorre los géneros de Goodreads, obtiene los libros y hasta 5 reseñas sin spoilers por libro.
2. **Embedder:** convierte el texto de las reseñas en vectores de 1024 dimensiones con `BAAI/bge-m3` y los sube a Pinecone junto con la metadata del libro.
3. **Worker:** genera el embedding de la consulta del usuario con el *mismo* modelo (`@cf/baai/bge-m3` en Workers AI) y hace una búsqueda top-K por similitud coseno en Pinecone.
4. **Frontend:** envía la consulta al Worker y muestra los libros ordenados por relevancia.

Como el notebook (pooling CLS + normalización L2) y Workers AI producen embeddings compatibles de `bge-m3`, las consultas y los documentos comparten el mismo espacio vectorial.

## Estructura del repositorio

```
proyecto_final/
├── index.html                                   # Frontend (página única)
├── worker.js                                    # Cloudflare Worker (API)
└── Proyecto_final_programacion_screaper.ipynb   # Scraper + embedder → Pinecone
```

### `index.html`
Página estática con un cuadro de texto y un botón **Search** (atajo: `Ctrl/Cmd + Enter`). Envía `POST {"query": "..."}` al endpoint `/query` del Worker y muestra hasta 100 resultados como tarjetas ordenadas con título, autor, calificación, género y enlace a la página de Goodreads.

### `worker.js`
Cloudflare Worker con soporte CORS y dos endpoints:

| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `POST /embed` | `{ "text": "..." }` | `{ "embedding": [ ... ] }` |
| `POST /query` | `{ "text": "..." }` o `{ "query": "..." }`, opcionales `topK` (1–100, por defecto 10), `namespace`, `filter` | Arreglo de matches de Pinecone con metadata |

### `Proyecto_final_programacion_screaper.ipynb`
Pensado para ejecutarse en **Google Colab con GPU**.

- **Scraper**
  - Lee los enlaces de géneros de `genres.txt` (obtenidos de `https://www.goodreads.com/genres/list?page=1…17`).
  - Por cada género visita hasta 10 libros y extrae título, autor, calificación, género y las 5 primeras reseñas (se omiten las reseñas ocultas por spoilers).
  - Limpia el texto (emojis, caracteres invisibles, comillas escapadas, normalización Unicode).
  - Guarda un `goodreads_books_<genero>.csv` por género y registra el progreso en `checked_genres.txt`, por lo que puede reanudarse.
  - Usa 2 hilos y 1 segundo de espera entre peticiones.
- **Embedder / carga a Pinecone**
  - Crea (o reutiliza) el índice `libros`: dimensión `1024`, métrica `cosine`, serverless en AWS `us-east-1`.
  - Carga todos los CSV, descarta filas sin texto de reseñas y las codifica con `BAAI/bge-m3` en fp16 sobre GPU, con lotes por presupuesto de tokens.
  - Sube los vectores en lotes paralelos. El ID del vector es el ID del libro en Goodreads; la metadata incluye `titulo`, `autor`, `genero`, `url`, `calificacion`, `source_file` y `text` (recortado para respetar el límite de 40 KB de metadata de Pinecone).

## Configuración

### Requisitos previos
- Cuenta de [Pinecone](https://www.pinecone.io/) y su API key
- Cuenta de [Cloudflare](https://dash.cloudflare.com/) con Workers AI habilitado
- Google Colab (o cualquier equipo) con GPU CUDA
- [Node.js](https://nodejs.org/) y [Wrangler](https://developers.cloudflare.com/workers/wrangler/) (`npm install -g wrangler`)

### 1. Construir el índice vectorial
1. Abre el notebook en Colab y selecciona un entorno con GPU.
2. Asegúrate de tener `genres.txt` (una ruta de género por línea, por ejemplo `/genres/fantasy`).
3. Define tu llave de Pinecone antes de ejecutar las celdas de Pinecone (nunca la subas al repositorio):
   ```python
   pinecone_key = "TU_API_KEY_DE_PINECONE"
   ```
4. Ejecuta las celdas del scraper y después las de Pinecone y embeddings.
5. Copia la **URL host** del índice `libros` desde la consola de Pinecone; el Worker la necesita.

### 2. Desplegar el Worker
Crea un `wrangler.toml` junto a `worker.js`:

```toml
name = "hacedor"
main = "worker.js"
compatibility_date = "2025-01-01"

[ai]
binding = "AI"
```

Agrega los secrets (los nombres deben coincidir con los que lee `worker.js`):

```bash
wrangler secret put pine        # API key de Pinecone
wrangler secret put pine_host   # Host del índice, p. ej. libros-xxxx.svc.aped-xxxx.pinecone.io
wrangler deploy
```

### 3. Apuntar el frontend a tu Worker
En `index.html`, actualiza:

```js
const WORKER_URL = "https://<tu-worker>.<tu-subdominio>.workers.dev/query";
```

Luego abre `index.html` en el navegador o publícalo con GitHub Pages / Cloudflare Pages.

## Referencia de configuración

| Nombre | Dónde | Propósito |
|---|---|---|
| `AI` | Binding del Worker | Workers AI, usado para `@cf/baai/bge-m3` |
| `pine` | Secret del Worker | API key de Pinecone |
| `pine_host` | Secret del Worker | Host del índice de Pinecone |
| `pinecone_key` | Variable del notebook | API key de Pinecone para la carga |
| `WORKER_URL` | `index.html` | Endpoint `/query` del Worker |
| `INDEX_NAME`, `DIMENSION`, `METRIC` | Notebook | `libros`, `1024`, `cosine` |

## Notas

- **Seguridad:** nunca subas API keys al repositorio. El Worker actualmente devuelve cualquier `Origin` en sus cabeceras CORS; restríngelo al dominio de tu frontend en producción.
- **Scraping:** la estructura de Goodreads puede cambiar y sus términos de servicio restringen el acceso automatizado. Usa el scraper de forma responsable, con fines educativos y a un ritmo moderado de peticiones.
- **La dimensión debe coincidir:** si el índice de Pinecone ya existe con otra dimensión, el notebook se detiene y pide recrearlo.

## Tecnologías

HTML/CSS/JavaScript · Cloudflare Workers + Workers AI · Pinecone · Python (requests, BeautifulSoup, pandas, PyTorch, Transformers)

## Autores

Francisco Adán Sánchez Sánchez
Natalia Peña García