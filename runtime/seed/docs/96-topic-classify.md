# Topic classify: topics for web text
<!-- section: more -->

## What it is for

**Topic classify** gives every row of a large set of text files its **topic**. A model reads each text and picks the two most likely of 24 topics, with how sure it is of each. The topics: Adult, Art & Design, Food & Dining, Games, Health, History, Home & Hobbies, Industrial, Literature, Politics, Religion, Science & Tech., Software Dev., Software, Sports & Fitness, Transportation, Travel, Crime & Law, Education & Jobs, Hardware, Entertainment, Social Life, Fashion & Beauty, Finance & Business. Use it to see what a corpus is about, to pick or drop topics before training a model, or to balance a dataset across topics.

It is made for **a lot of text**: terabytes of web text on many GPUs. IDCP runs it as a flow with two operators, from the package `topic_classify`:

- **`topic_tasks`** cuts the files into **tasks**, pieces of about 100,000 rows each, without copying anything.
- **`topic_classify`** classifies the tasks on GPUs, one worker per GPU, and writes one result file per task.

The flow **`example-topic-classify`** under **Flows** uses both and then counts the documents per topic. Start from it.

### The idea in plain words

Classifying billions of rows one by one would be slow, so the work is cut into tasks, and every GPU of the cluster works on its own tasks at the same time. Each GPU gets helpers on the CPU (the **tokenizer processes**) that turn text into the numbers the model reads, so the GPU never waits for text. The results are small Parquet files, one per task, that say for each row of the source which topic it has. They do not hold the text itself: you join them back to the source when you need both.

### Words used on this page

| Word | Meaning |
|---|---|
| **Task** | A run of whole **row groups** of one Parquet file, about `target_rows` rows (100,000 by default). One item of the flow. |
| **Row group** | The blocks a Parquet file is stored in. A task is always made of whole row groups, so a file stored as one row group of 1,000,000 rows gives one task of 1,000,000 rows. |
| **Actor** | A Ray worker that stays alive for the whole step. `topic_classify` runs one actor per GPU: it loads the model once and then works on task after task. |
| **Tokenizer process** | A CPU process of an actor that reads a task's text and turns it into tokens, in batches for the GPU. 6 per GPU by default. |
| **Token** | A piece of a word, what the model reads. The model reads the first `max_len` tokens of each text (512 by default). |

## What you need

| What | Where | Notes |
|---|---|---|
| **GPU Ray workers** | the Ray cluster | each with an NVIDIA GPU, running the GPU image `idcp-ray-gpu-ocrfix` (1.3.0 or newer; the cluster runs 1.3.1) on NVIDIA driver 580 or newer. The image has PyTorch, transformers, tokenizers and xformers, so nothing is installed when a run starts. See [Running on Ray](/docs/running-on-ray), *GPU workers*. |
| **The model** | `cold:models/topic-classifier-nourl` | the folder of WebOrganizer/TopicClassifier-NoURL as Hugging Face has it, with the model's own code (`modeling.py`, `configuration.py`). The release has it in its `models` folder: upload it with **Storage → cold → models → Upload a folder**. It is never downloaded from the internet. |
| **The text** | any storage backend | Parquet files with a text column (default `text`), or JSON Lines files. The example reads the Nemotron sample under `cold:nemotron/`. |

On the CPU image `idcp-ray` the step cannot run: it needs a GPU, and the package's libraries would have to be installed from a package server.

## Running the example

1. **Check the model.** Open **Storage → cold → Folders → models → topic-classifier-nourl**: it should hold `config.json`, the weights (`model.safetensors`), the tokenizer files and `modeling.py`.
2. **Open the flow** `example-topic-classify` under **Flows**. Its steps:

```
tasks       topic_tasks        every Parquet file under cold:/nemotron → tasks of about 100,000 rows
   │
topics      topic_classify     4 GPUs (one actor each), 4 tasks at a time → cold:tables/topics/<run id>/
   │
per_topic   aggregate_records  documents and average probability per topic
```

3. **Run it.** The run parameters:

| Parameter | Default | Meaning |
|---|---|---|
| `backend`, `prefix` | `cold`, `nemotron` | where the text files are |
| `target_rows` | `100000` | rows per task |
| `out_backend`, `out_folder` | `cold`, `tables/topics` | where the result files go (a folder per run) |

The preset **benchmark: 12 files in cold:/nemotron-bench** reads a larger set and writes to `tables/topics-bench`, to measure speed.

4. **Watch it.** On the run page, the step `topics` shows its tasks. Its log shows a throughput line every 30 seconds (see *Speed* below).
5. **Look at the results.** The step `per_topic` has one row per topic: `docs` (how many documents) and `avg_prob` (how sure the model was on average). The result files are in **Storage → cold → tables/topics/<run id>/**.

The example leaves out the folder `Nemotron-Code-Metadata` of the sample (`exclude` on the step `tasks`): those files have no text column, and their task would fail.

**A second run** reuses every task whose file did not change (the run's cache): only new or changed files are classified again. A changed `target_rows` makes new tasks, so everything is classified again.

## The two operators

### topic_tasks

Lists the files under `backend`/`prefix` (sub-folders too) that match `include` and not `exclude`, and reads only each Parquet file's **footer**: how many rows each row group has. From that it makes the tasks. Nothing is copied, so listing even thousands of files is quick.

| Parameter | Default | Meaning |
|---|---|---|
| `backend`, `prefix` | `cold`, empty | where the files are |
| `include` | `["**/*.parquet"]` | which files (`**` = any depth); for JSON Lines `["**/*.jsonl"]` |
| `exclude` | `[]` | files to leave out, e.g. `["**/stats/**"]` |
| `target_rows` | `100000` | rows per task (whole row groups, so a task may be a little larger) |
| `threads` | `32` | footers read at once |

Each task is an item with a key such as `part-00000/rg00000-00002` (row groups 0 and 1 of `part-00000.parquet`). A JSON Lines file is always one task: it cannot be read from the middle.

### topic_classify

Runs on GPUs with the strategy **`ray_actors`**: **replicas** = how many GPUs work at once, one actor each. The parameters you change most:

| Parameter | Default | Meaning |
|---|---|---|
| `model` | `idfp://cold/models/topic-classifier-nourl` | the model folder in IDCP storage |
| `text_col` | `text` | the column with the text |
| `keep_cols` | `id` | columns copied into the results, comma-separated (`id,url`) |
| `max_len` | `512` | tokens of each text the model reads: **the biggest speed knob** (smaller is faster, but long texts are judged by a shorter beginning) |
| `token_budget` | `131072` | tokens per GPU batch: lower it if the GPU runs out of memory |
| `tok_workers` | `6` | tokenizer processes per GPU |
| `save_probs` | `false` | also store all 24 probabilities |

All parameters, with what each does inside, are in [Standard operators](/docs/standard-operators#topic_tasks-and-topic_classify), *topic_classify: the topics*. The code, step by step, is in [Standard operators: how they work](/docs/operators-explained#topic_tasks-and-topic_classify).

### How a task is classified

```
one actor = one GPU
  tokenizer processes (CPU, 6)        GPU loop                  writer
  read the task's text column  ─▶     model in bfloat16,   ─▶   one Parquet file per task
  cut, tokenize, sort by length,      xformers unpadding        into the step's folder
  make batches
```

1. A tokenizer process takes a whole task: it reads only the text column and the `keep_cols` of its row groups, cuts each text to `max_len × chars_per_token` characters, tokenizes them and sorts them by length, so each batch holds texts of about the same length and little is spent on padding.
2. The GPU loop runs the model on batch after batch. With xformers (in the image), padding costs no work.
3. The writer puts each task's results together and writes its file. The task's item is done when its file is stored.

The model is loaded **once per actor**. Each machine copies it from storage **once** into its model cache (`/home/ray/.cache/idfp/models` in the Ray container); the other actors of that machine use the same copy. When the files in storage change, the next run copies them again.

## What it writes

One Parquet file per task, without the text:

| Column | Meaning |
|---|---|
| *the `keep_cols` columns* | e.g. `id`, as in the source |
| `row_idx` | the row's number in its **source file**, from 0 |
| `topic_id`, `topic` | the most likely topic: its number (0–23) and name |
| `topic_prob` | how sure the model is of it (0–1) |
| `topic2_id`, `topic2_prob` | the second most likely topic |
| `probs` | all 24 probabilities, only with `save_probs` |

The file of a task is `<out_folder>/<run id>/<file>/rgAAAAA-BBBBB.parquet`: the source file's path, then its row groups. **To put topics next to the texts**, join a result file with its source file: row `row_idx` of the source is the result's row. With `keep_cols: id`, joining on `id` works too.

## Speed and sizing

Every 30 seconds the step's log shows a line such as `docs/s=… tok/s=… pad_eff=… gpu_busy=…`:

| Value | What it tells |
|---|---|
| `docs/s` | documents per second on this GPU: total rows ÷ (`docs/s` × GPUs) gives a rough time for a run |
| `pad_eff` | real tokens ÷ tokens with padding: near 1 is good |
| `gpu_busy` | near 1: the GPU is the limit, as it should be. Clearly below 1: the GPU waits for text, so add `tok_workers` (and `num_cpus` with them) or a larger batch size |

How to size a run:

1. **Count the tasks**: about the total rows ÷ `target_rows`, at least one per file. Small row groups make even tasks; a file written as one large row group is one large task (see `split_parquet` to write smaller row groups).
2. **GPUs**: replicas = the GPUs you want to use (fewer start if fewer are free). Have clearly more tasks than replicas × batch size, so no GPU sits idle at the end.
3. **Batch size** (tasks an actor gets at a time): at least `tok_workers` (6), so every tokenizer process has a task.
4. **CPUs**: the step's resources are `num_gpus: 1, num_cpus: 16`. The tokenizer processes use `tok_workers × tok_threads` threads (12 by default); when you change those, change `num_cpus` too.
5. **Try a small run first**: point `prefix` or `include` at one or two files, look at `docs/s` and `gpu_busy`, then run everything.

## Compared with the stand-alone program

The package **is** the topic_classify program: its own code for reading files, tokenizing, batching, the model and writing results, so a flow writes **the same result files**. Only these differ:

| | The program | In IDCP |
|---|---|---|
| Tasks | `make_tasks.py` fills a Redis queue | `topic_tasks` makes them as items of the run |
| Files | a shared folder (`--data-root`, `--output`) | IDCP storage: the input folder and the step's output folder |
| Doing a task again | outputs that exist are skipped | the run's cache, retries and progress |
| Installing | the program's `wheels` folder, on each machine | nothing: the GPU Ray image has all the libraries |
| transformers | 4.x only | 4.x and 5.x (the package rebuilds what transformers 5 leaves empty when loading this model) |

The program's `wheels` folder has other versions than the GPU image (for example torch 2.15 for CUDA 13; the image has torch 2.11 for CUDA 12.8). **Do not install those wheels on the Ray workers**: they would replace the image's libraries, which the other GPU operators and vLLM need. The results are the same topics; probabilities may differ in their last digits between library versions.

## Troubleshooting

| What you see | Why | What to do |
|---|---|---|
| A task fails with *KeyError: text column 'text' not in [...]* | that file has no column `text` | set `text_col` to the file's text column, or leave such files out with `exclude` on `topic_tasks`. **file_info** on the folder shows each file's columns. Files with different column names need separate `topic_tasks` → `topic_classify` steps. |
| *model …: no files there* | the model folder in storage is empty or misnamed | upload the model folder to `cold:models/topic-classifier-nourl`, or set `model` |
| The step waits and never starts | no free GPU for the actors | look at **Ray workers** on the Dashboard; lower replicas, or wait for the other runs |
| *GPU … has X GB free … but the step needs N GB* | another program uses the GPU | run again when it is free (see [Running on Ray](/docs/running-on-ray), *GPU memory*) |
| CUDA out of memory | the batches are too large for the GPU | lower `token_budget` or `max_bs` |
| A worker runs out of memory (RAM) | many large tasks held at once | lower `target_rows`, `tok_workers` or `prefetch` |
| The log warns *xformers unpadding disabled* | xformers is missing (not the GPU image) | use the GPU image; without xformers it runs, much slower |
| Slow, `gpu_busy` well below 1 | the tokenizer processes cannot keep up | more `tok_workers` (and `num_cpus`), a larger batch size, or a smaller `max_len` |
