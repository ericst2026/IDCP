# 存储
<!-- translation: source=72a8a98acfb2c5ed machine -->

一个**存储后端**是 IDCP 保存**文件**的地方：流程读取的原始文件、每个运行的工作文件，以及结果流程发布的文件。每个后端都有一个**名称**（在流程中广泛使用：`cold`、`warm`、`hot`、`fast-3fs`…），并且属于两种类型中的一种：

| 类型 | 说明 | 示例 |
|---|---|---|
| **S3 兼容对象存储** | 通过网络访问的存储桶 | MinIO、Ceph RGW、AWS S3、Wasabi、R2 … |
| **共享文件夹**（POSIX） | 挂载在机器上的文件夹 | 本地磁盘、NFS、BeeGFS、3FS、Lustre、SMB 挂载 |

存储后端是 IDCP 自己的**文件区域**。流程读取或写入的外部系统（如合作伙伴的 SFTP 服务器、数据库、其他团队的存储桶）应注册为 [数据源](/docs/data-sources)。

每个后端还具有一个层级标签：**cold**（原始归档）、**warm**（运行工作区域）、**hot**（发布结果）。您可以注册任意数量的后端；步骤通过名称选择它们（例如 `list_files` 使用 `backend: cold`）。

## 层级：cold、warm、hot

| 层级 | 用途 | 典型后端 |
|---|---|---|
| **cold** | 原始归档：流程读取的原始文件 | 大容量、低成本的对象存储 |
| **warm** | 运行工作区域：每个步骤的中间结果 | 每个 Ray 工作者都能快速访问的存储 |
| **hot** | 发布结果：其他流程和用户使用的文件 | 用户和其他系统可读取的存储 |

层级是一个**标签**：它在存储页面中对后端进行分组和着色，并告诉用户该后端的用途。它**不会改变文件的存储方式**。在流程中，重要的是后端的**名称**，平台的默认值使用这些名称：

| 默认值 | 后端名称 |
|---|---|
| 运行写入其工作文件（工作存储） | **管理 → 设置 → 默认工作存储**（`warm`，或服务器的 `IDFP_RUN_ROOT_BACKEND`，直到管理员更改） |
| `list_files` 读取的后端 | `cold` |
| `publish_files` 写入的后端 | `hot` |

因此，一个全新的安装通常有三个后端，名称分别为 `cold`、`warm` 和 `hot`。您可以添加更多后端，名称可以是任意的。

## 添加或编辑后端

仅管理员可用：**存储 → 添加后端**，选择类型，填写表单，**保存**。

| 字段 | 类型 | 含义 |
|---|---|---|
| **名称** | 两种类型 | 流程如何引用它。任何语言，最多 200 个字符，不能包含 `/`。之后不能更改 |
| **描述** | 两种类型 | 显示在名称下方的自由文本 |
| **存储层级** | 两种类型 | 冷、温或热（新的 S3 后端默认为冷，新的文件夹默认为热） |
| **端点 URL** | S3 | 服务器地址，例如 `http://minio:9000`；AWS S3 为空 |
| **存储桶** | S3 | 存储桶（必填） |
| **区域** | S3 | 存储桶的区域，当服务需要时 |
| **访问密钥 ID** / **秘密访问密钥** | S3 | 身份验证凭据 |
| **挂载路径** | 文件夹 | 文件夹路径，例如 `/data/hot`（必填，必须是绝对路径，以 `/` 开头）。它必须是 **API 主机和每个 Ray 节点上的相同路径** |

要更改后端，请使用其行上的编辑（铅笔）图标。**检查保存的设置**在表单中测试保存的设置（先保存，然后检查）。垃圾桶图标将后端从 IDCP 中移除（其文件仍保留在原处）；在后端是默认工作存储或备份目标、流程在其上写入运行或有步骤读取或写入它时（详情面板的 **用于** 列表它们），以及当它是唯一后端时，将拒绝此操作。

每个后端必须可以从 **API 主机**（用于浏览、上传和检查）和从 **每个 Ray 工作者**（用于运行）访问。仅在 API 主机上挂载的文件夹在存储页面上可以正常工作，但在运行时会失败。

Ray 工作者通常以不同于 API 的用户身份运行。IDCP 自己在文件夹后端中创建的文件夹和文件（后端首次检查时的文件夹、**新建文件夹**、上传）将具有与它们所在文件夹相同的访问权限，因此请为工作用户授予后端父文件夹的访问权限（例如相同的拥有者，或对所有人可写），这样工作人员也可以在此处写入。

## 另一台服务器上的存储

存储不一定需要在 IDCP 运行的机器上。如何连接取决于存储类型。

**另一台服务器上的 S3 兼容对象存储（MinIO、Ceph RGW 等）** 不需要任何准备：添加一个 S3 后端，使用服务器的地址作为 **端点 URL**，例如 `http://10.0.0.30:9000`（S3 API 端口，而不是 Web 控制台的端口）。不要写 `localhost`：在 IDCP 容器内部，这指的是容器本身。API 和每个 Ray 工作节点都必须能够访问该地址（在防火墙中开放端口）。

**另一台服务器上的共享文件系统（3FS、BeeGFS、NFS、Lustre、SMB 共享等）** 被用作 **共享文件夹**。IDCP 本身不会连接到文件系统：操作系统会挂载它，而 IDCP 使用已挂载的文件夹。因此有三个步骤：在机器上挂载它，将文件夹传递给 IDCP 容器，然后添加后端。

### 工作原理：`hot` 后端已经是一个示例

新安装的 `hot` 后端是一个共享文件夹。其文件位于 `docker-compose.yml` 旁边的 `data/hot` 文件夹中，`docker-compose.yml` 会将该文件夹传递给 API 和每个 Ray 容器，作为 `/data/hot`：

```
on the machine                     inside the containers (idcp-api, ray-head, every ray-worker)
<IDCP folder>/data/hot     ──►     /data/hot           ◄── the hot backend's Mount path
```

另一个服务器上的共享文件系统工作方式相同。只有左侧部分会变化：文件夹是该文件系统挂载的位置，而文件实际存储在另一台服务器上。

```
3FS / NFS server  ── network ──►  /mnt/3fs on each machine  ──►  /mnt/shared in the containers  ◄── Mount path
```

### 步骤说明（Docker）

示例：一个 NFS 服务器 `10.0.0.20` 共享了 `/export/idcp` 文件夹。对于 3FS、BeeGFS 或 Lustre，只有第一步不同：请使用该文件系统自带的客户端进行挂载，具体操作请参考其文档。

**1. 在每台运行 IDCP 或 Ray 工作节点的机器上，将文件系统挂载到相同的路径**，例如 `/mnt/3fs`。在 Linux 系统中，对于 NFS：

```
sudo mkdir -p /mnt/3fs
sudo mount -t nfs 10.0.0.20:/export/idcp /mnt/3fs
# so that it is mounted again after a restart, add this line to /etc/fstab:
# 10.0.0.20:/export/idcp  /mnt/3fs  nfs  defaults,_netdev  0 0
ls /mnt/3fs        # check: you see the files of the other server
```

在装有 Docker Desktop 的 Windows 电脑上，将共享文件夹映射到一个驱动器字母或文件夹，并使用该路径（例如 `D:/shared`）。

**2. 将文件夹传递给 IDCP 的容器。** IDCP 提供了名为 `docker-compose.shared-fs.yml` 的文件用于此目的。
在 `.env` 文件中（位于 `docker-compose.yml` 旁边）设置：

```
IDCP_SHARED_FS_HOST_PATH=/mnt/3fs      # the folder on the machine (step 1)
IDCP_SHARED_FS_PATH=/mnt/shared        # where IDCP sees it (optional; /mnt/shared when not set)
```

然后将该文件添加到您通常的启动命令中来启动 IDCP，例如：

```
docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.shared-fs.yml up -d --no-build --scale ray-worker=2
```

检查每个容器是否能看到文件：

```
docker exec idcp-api ls /mnt/shared
docker exec idcp-ray-head ls /mnt/shared
docker exec idcp-ray-worker-1 ls /mnt/shared
```

This file reaches only the containers that `docker compose` starts on this machine. Ray machines started with
`docker run` (the Ray cluster install guide) need the folder too: add `-v /mnt/3fs:/mnt/shared` to their `docker run`,
the same two paths as above, then check with `docker exec ray-head ls /mnt/shared` on each of them.

Keep the `-f docker-compose.shared-fs.yml` in every later start command (or add it to `COMPOSE_FILE` in `.env`;
see the Docker install guide), or the containers start without the folder.

**3. Add the backend.** **Storage → Add backend → Shared folder**:

| Field | Example |
|---|---|
| Name | `shared-fs` (any name; flows use it) |
| Tier | the use you have in mind: **hot** for published results, **warm** as a work storage, **cold** for raw files |
| Mount path | `/mnt/shared` (the `IDCP_SHARED_FS_PATH` of step 2, not the machine's `/mnt/3fs`) |

**Save**, then **Check saved settings**: it should say *up*.

**4. Use it.** For example, a flow whose `list_files` step has `backend: shared-fs` reads the files there, and with
**Flow settings → Work storage** `shared-fs` the runs write their files there too. Try it with a small flow first:
if the run succeeds, the Ray workers read and write the shared file system as well.

**On Kubernetes**, make a PersistentVolume for the file system (NFS has one built in; 3FS and BeeGFS have CSI
drivers), a PersistentVolumeClaim, and mount the claim at the same path in the API, Ray head and Ray worker pods,
like the `idcp-hot` claim in `deploy/k8s/api.yaml` and `deploy/k8s/ray.yaml`. **Without containers**, step 1 is
enough: use the machine's mount path (`/mnt/3fs`) as the Mount path.

**If something is wrong**

| What you see | Why | What to do |
|---|---|
| `docker compose` says *set IDCP_SHARED_FS_HOST_PATH* | step 2's setting is missing | add it to `.env` |
| *Check* says *down*, or `ls /mnt/shared` in the container is empty | the file system is not mounted on that machine, or was mounted after the containers started | mount it (step 1), then restart the containers |
| *Check* is *up* but runs fail with *No such file* or *Permission denied* | a worker machine does not have the mount, or the workers' user may not write there | mount it on every worker machine; give the folder write access for the workers' user (see the note on users above) |
| files written by runs are owned by an unknown user on the server | Ray workers run as user `ray` (uid 1000) | allow uid 1000 on the file server, or map it in the export's settings |

## 密钥

**Secret access key** 是一个密钥：

- 它永远不会返回到浏览器：表单中显示为 `••••`。保持原样以保留已保存的密钥，或输入新的密钥以替换它；
- 管理员可以点击 **Show** 查看它；每次查看都会记录在审计日志中 (`storage.reveal`)；
- 当服务器拥有主密钥 (`IDFP_SECRET_KEY`) 时，密钥会加密存储；详见 [Settings → Stored secrets](/docs/settings#stored-secrets-the-master-key)。

访问密钥 ID、端点和存储桶不是密钥，会向所有人显示。

## 存储页面

该页面按层级对后端进行分组（每个层级都有自己的颜色），并显示每个后端的以下信息：

| 列 | 显示内容 |
|---|---|
| **名称** | 名称和描述 |
| **类型** | S3 兼容对象存储或共享文件夹 |
| **位置** | 端点和存储桶，或挂载路径 |
| **健康状态** | 上次检查时的 *up* 或 *down* 状态，以及延迟 |
| **24 小时延迟** | 最近 24 小时检查的小线图；红色标记显示它处于 *down* 的时间。悬停查看检查次数、中位延迟和最大延迟 |
| **使用情况** | 已使用的空间和文件数量；对于文件夹后端，还显示磁盘的可用空间 |

**健康检查。** 默认情况下，每个后端每 5 分钟检查一次：S3 后端会列出其存储桶中的一个对象；文件夹后端如果缺失则会创建该文件夹，然后列出它。每次检查会保留一周。当后端停止运行或恢复运行时，管理员会收到通知 (`storage.down`, `storage.up`)。行上的 **Check** 图标可立即检查该后端。

**使用情况。** 默认情况下，每个后端每 6 小时在后台进行一次测量：总大小、文件数量以及最大的顶层文件夹。测量在达到一百万文件时停止计数；大小则显示为 **+**（例如 `12 TB+`），表示实际大小至少为该值。管理员可以在 **Admin → Settings → Runs & storage → Storage checks** 中更改这两个间隔。

## 后端的详情

点击一行后端的条目以查看其详情：

- **设置** 和 **健康状态**（包含最后一次检查的时间及其错误信息，如有）；
- **用途**：是否是平台的默认工作区，哪些流程将运行写入此工作区（工作存储），
  以及哪些流程的步骤读取或写入它（`list_files`、`publish_files` 中带有 `backend:` 此名称）；
- **空间**：对于文件夹后端，显示磁盘的已用空间、总空间和空闲空间（条形图在超过 75% 时变为橙色，超过 90% 时变为红色）；存储在此后端上的**运行文件**，按流程分类，每个流程的最大运行（有助于决定删除哪些运行文件；参见 [运行](/docs/runs)）；
- **此处存储的所有内容**：从最后一次测量以来，按顶层文件夹分类的总大小和文件数量。**立即测量** / **再次测量**（仅限管理员）会立即进行测量；在大型后端上，此操作可能需要较长时间；
- **发现的文件夹**：最后一次**扫描**所发现的内容：前两级文件夹及其文件，对于 CSV、JSON Lines 和 Parquet 文件，还会显示其列。运行文件夹（`runs/`）和备份文件夹将被排除。发现的文件夹还不是数据集：**添加为数据集** 可将其变为数据集。扫描、其计划和设置与数据源的工作方式相同（参见 [数据源：扫描发现了什么](/docs/data-sources) 中的“表格：扫描发现了什么”）。

## 工作存储

**工作存储** 是流程的运行写入其步骤输出的地方（`runs/<run id>/`）。平台默认值设置在
**管理 → 设置 → 默认工作存储**（`warm`，或服务器的 `IDFP_RUN_ROOT_BACKEND`，直到管理员更改它）；**存储** 页面会标记该后端。一个流程可以在 **流程设置** 中选择另一个后端（例如，用于大任务的快速 3FS 后端）。
每个 Ray 工作节点都必须能够访问该后端。运行文件是 [导出数据集](/docs/datasets) 所指向的，因此请保持工作存储的可靠性。

### 浏览和上传文件

**浏览**（后端上的文件夹图标）一次显示一个文件夹层级：点击文件夹以打开它，**上一级** 返回上一层，下载图标用于获取文件。它会列出最多 5000 个文件夹条目；如果条目更多，会显示提示信息。搜索和 *类型* 过滤器（文件夹、文件）在文件夹内有效。所有人都可以浏览和下载。

**从您的计算机上传文件**（工程师和管理员）到您正在浏览的文件夹中：

1. 使用 **浏览** 打开后端，并进入应接收文件的文件夹（或使用 **新建文件夹** 创建它）。
2. 可以将文件或整个文件夹 **拖放** 到窗口中，或使用工具栏：**上传文件**（选择一个或多个文件）或 **上传文件夹**（整个文件夹及其子文件夹；其结构将被保留）。
3. 一个进度条会逐个显示文件的上传进度。如果已存在同名文件，系统会询问是否 **替换** 它。

然后流程可以像平常一样读取该文件夹，例如一个 `list_files` 步骤，其 `backend: cold` 和 `prefix:` 指向该文件夹。

**示例：** 要处理 300 份新合同，浏览 `cold`，创建文件夹 `contracts/2026-batch`，将 300 份 PDF 文件拖放到窗口中，然后运行一个流程，其 `list_files` 步骤具有 `backend: cold`、`prefix: contracts/2026-batch` 和 `include: ["**/*.pdf"]`。

- 文件直接发送到后端，因此大文件也没问题。每个文件的大小限制由管理员在 **管理 → 设置 → 运行与存储 → 上传限制** 中设置（默认为 2 GB；S3 存储接受每个文件最大 5 GB）。
- 文件逐个上传。如果其中一个失败，上传会在该文件处停止，并显示错误信息；该文件之前的文件已经存储。
- **新建文件夹** 在当前文件夹内创建一个文件夹。在 S3 存储中，文件夹只有在包含文件后才存在，因此请立即上传文件到该文件夹中。
- **删除**（文件上的垃圾桶图标）仅对管理员可用，并会先询问确认。读取已删除文件的流程将不再找到该文件。此操作不可撤销。
- **添加到数据集** 将您当前所在的文件夹添加到目录中（参见 [数据集](/docs/datasets)）。
- 每次上传、删除和新建文件夹都会记录在审计日志中（`storage.upload`、`storage.file_delete`、`storage.folder_create`）。

## 谁可以做什么

| 操作 | 谁 |
|---|---|
| 查看存储页面、详情、浏览、下载、**检查** | 所有人 |
| 上传文件、创建文件夹 | 工程师和管理员 |
| 删除文件、**立即测量**、添加或编辑后端、**显示** 密码 | 管理员 |
