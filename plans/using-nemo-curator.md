# NeMo Curator operators: import and results

*Draft. The text tools are built, tested and in use. The GPU tools are a plan, to be discussed later.*

IDCP takes NeMo Curator's tools into the platform as ordinary operators. We don't run Curator's own pipeline engine. An admin imports each new Curator release from its source zip. IDCP turns the release into a new version of the operators, with a report of what changed.

## Result: the text tools are built

### Import NeMo Curator

An admin opens **Operators → Import NeMo Curator** and chooses Curator's source code zip.
- **Check** shows a report and publishes nothing.
- **Import** publishes a new version of the `curator_text` package, marked official.

Step by step, and the meaning of each line in the report, is in [Standard operators](/docs/standard-operators) under *Updating them: Import NeMo Curator*.

| Operator | Does |
| --- | --- |
| `curator_text_filter` | runs any Curator text filter, chosen by name (35 in Curator 1.5.0); keeps or drops each document, and can store the score |
| `curator_text_modify` | runs any Curator text modifier, chosen by name (Unicode fixes, URL and markdown removal and others) |
| `curator_text_add_id` | gives each document an id |
| `curator_text_split` | splits a document into parts, for example paragraphs |
| `curator_text_join` | joins the parts back together |
| `curator_text_exact_dedup` | removes documents with exactly the same text |

### How it works

- **No installation.** Curator is not installed on the workers. The import copies Curator's filter, modifier and helper code into the operator package and rewrites its imports, so the code runs without Curator. Nothing is downloaded at run time, so it works offline.
- **The version follows Curator.** Curator 1.4.0 becomes operator version 1.4.0.
- **Cached results stay correct.** A new Curator release is a new operator version, and the operator version is part of the cache key. Results made with an older release are never reused by mistake.
- **The report** lists the classes added and removed, the settings changed, the code changed, and the classes that need a library the workers don't have.
- **Refused imports:**
  - the same code again ("nothing to import");
  - an older release, unless **Allow an older release** is ticked.

### Test results

The old hand-made `curator_text` package was removed. Curator 1.3.0, then 1.4.0, then 1.5.0 were then imported in that order. After each import, the two example Curator flows ran successfully, and none of their results came from the cache. On our Ray workers, 34 of the 35 filters load; the exception is TokenCountFilter (see Limits). Later, 1.5.0 was imported again as 1.5.1, with IDCP's fixed filter operator: TokenCountFilter and HistogramFilter take their files from IDCP storage. On the GPU Ray image, all 35 filters load.

| Release | What changed |
| --- | --- |
| 1.4.0 | added FastTextLangId |
| 1.5.0 | MarkdownRemover gained 4 settings; the code of 15 classes and of the shared text helpers changed |

Re-importing 1.5.0 was refused as "nothing to import". Importing 1.4.0 afterwards was refused as older.

### Limits

- **TokenCountFilter** needs the `transformers` library, which only the GPU Ray image has. On the CPU image, a step that uses it fails with a message naming the library. Its `hf_model_name` must be a tokenizer folder in IDCP storage (`idfp://cold/models/...`), because the workers do not download from Hugging Face.
- **HistogramFilter** needs Curator's histogram files. On workers without internet, upload the unpacked `histograms/` folder to storage and give its parent folder as `cache_dir` (`idfp://...`).
- **The fastText filters** need their model file on the workers.

## Not imported, and why

| Part of Curator | Why |
| --- | --- |
| Classifiers (quality, domain, content type, fineweb-edu, safety and others) | They run Hugging Face models on a GPU through Curator's engine |
| Embedders and semantic dedup | They need a GPU and GPU libraries (vLLM, cuML) |
| Models | Base code for the classifiers; nothing to run on its own |
| IO readers and writers | IDCP's connectors already read and write data |
| Download (Common Crawl, arXiv, Wikipedia) | They need Curator's engine. They could become source operators later |
| Experimental translation | Needs an LLM service, and the code is still experimental |

## Later: the GPU tools (plan)

This part is not built. We'll take it up again later.

### Plan

1. **Install Curator in the worker image.** Curator, torch and transformers go into the Ray worker image; vLLM and cuML go into a separate GPU image. The image is built once on a machine with internet, then moved to the offline machine with `docker save` and `docker load`. This adds about 3–4 GB.
2. **The import generates adapter operators.** It adds `curator_classify`, `curator_embed` and `curator_semantic_dedup`, each choosing its tool by name. An adapter turns IDCP rows into a Curator batch, runs the stage, and turns the result back into rows.
3. **Without a GPU:**
   - The operators declare that they need 1 GPU. A run is refused at start until a GPU node joins the cluster.
   - The classifiers get a `device: cpu` setting, for slow tests on a few rows.

### Offline: a local model store

Curator loads its models from Hugging Face when a stage starts. Offline, the models come from a local store instead:

- **The store** is a `models/` folder on hot storage, shared by all workers. Models are copied there on a machine with internet, or uploaded through **Storage**.
- **No internet on workers:** they run with `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1`.
- **Each operator has a `model` setting.** A missing model refuses the run at start, naming the model.
- **The import report** lists which models each operator needs, and which are already in the store.
- **A download script,** run on a machine with internet, downloads the chosen models into a folder you can copy across.
- **The fastText models** use the same store.

| Operator | Model | Size (approximate) |
| --- | --- | --- |
| quality, content type, domain, multilingual domain, prompt complexity, fineweb-edu | NVIDIA's DeBERTa classifiers, `HuggingFaceFW/fineweb-edu-classifier` | 0.2–1.5 GB each |
| safety (Aegis), instruction data guard | `meta-llama/LlamaGuard-7b` plus NVIDIA's add-on weights | about 14 GB |
| embedder | `sentence-transformers/all-MiniLM-L6-v2` | about 0.1 GB |
| semantic dedup | `google/embeddinggemma-300m` | about 1.2 GB |

LlamaGuard-7b and embeddinggemma are gated. Before you can download them, you must accept Meta's or Google's licence on Hugging Face while online.

### Open questions

1. When will a GPU node be available, and with which CUDA version?
2. Which classifiers and models are needed first?
3. Is the larger worker image acceptable on CPU-only nodes, or should Curator only be installed in a GPU image?
