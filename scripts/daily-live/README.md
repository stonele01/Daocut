# 每日直播回放与整场分析

适用于一台 Windows 调度机、一个已登录的 Windows 用户、一个直播账号、每天一场可唯一识别的回放。程序连接指定目录公告的本机 Daocut Studio 0.2.102。当前交付保留本地结果，正式来源页、调度时间、目录和共享发布选项待配置。

## 配置

把 `config.example.json` 复制到本机受控的数据盘目录，填写下列值。用一个长期保留的本地 `stateRoot` 负责同一账号的全部日期。

| 配置 | 填法 |
| --- | --- |
| `pageTemplate`、`uploaderId` | 能返回一场回放的页面及平台账号 ID。网址可以包含 `{date}`，展开为北京时间的 `YYYY-MM-DD`。内置适配器要求 yt-dlp 能识别账号、稳定场次 ID、完整时长及 `was_live`。账号列表、商家后台或一次多场需要结合实际页面另行接入。 |
| `dateOffsetDays`、`dateField` | `0` 查当天，`-1` 查前一天。按平台实测选择 `release_timestamp` 或 `timestamp`，应与业务采用的场次日期一致，尤其需核对跨午夜和延迟上传的回放。 |
| `downloadRoot`、`folderFormat` | 录播父目录的绝对路径，NAS 使用 UNC。日期目录支持 `YYYY-MM-DD`、`YYYY/MM.DD`、`MM.DD`。年年复用同一根目录时建议带年份。首次遇到目标目录已有其他视频会停下核对历史场次。 |
| `stateRoot`、`studioHome` | 前者是本地持久账本目录，后者是指定已登录 Studio 的 `run.json` 所在目录。真实账号配置及账本放在版本库之外。 |
| `cookiesFromBrowser` | 公开页面留空。需要登录时，按已获授权的浏览器和专用配置填写 yt-dlp 的浏览器选择值。网页会话与 Daocut 公司会话各自独立。 |
| `ytDlp`、`ffprobe`、`ffmpegLocation` | 建议给出前两者的可执行文件绝对路径和 FFmpeg 所在目录。调度机需事先备好这些工具。 |

网页解析及分片下载使用 yt-dlp，容器、音视频流和包扫描使用 ffprobe。[yt-dlp 文档](https://github.com/yt-dlp/yt-dlp#readme) · [ffprobe 文档](https://ffmpeg.org/ffprobe.html)

## 验证与启用

从仓库根目录运行。下面的变量应替换为确认后的配置文件、目标直播日期和执行时间。

```powershell
node --test scripts/daily-live/run.test.mjs
node scripts/daily-live/run.mjs --config $configFile --check-config
node scripts/daily-live/run.mjs --config $configFile --check-source --date $liveDate
.\scripts\daily-live\register.ps1 -Config $configFile -At $time -WhatIf
```

`--check-config` 只校验配置字段。`--check-source` 使用配置的网页登录方式读取元数据，输出场次和预计时长，供对照平台页面。单场正式执行会下载视频、初始化共享目录、打开工程，并可能计费。首次真实场次验收通过后可登记 Windows 任务。

```powershell
node scripts/daily-live/run.mjs --config $configFile --date $liveDate
.\scripts\daily-live\register.ps1 -Config $configFile -At $time
```

执行时间采用 24 小时制 `HH:mm`。注册脚本要求 Windows 时区为北京时间，使用当前用户交互会话。运行时该用户需已登录，Studio 需在线且已登录公司账号。Windows 错过计划后可在可用时启动，目标日期按实际唤起时间计算。补处理更早的一天可用 `--date` 显式指定。

## 汇总与恢复

每场账本位于 `stateRoot/YYYY-MM-DD.json`。其中记录场次、视频路径组成、时长、大小、工程 ID、启动意图和结果。正常结束后可直接读取 `result.status`、`products`、`plans`、`sources`、`incomplete` 和 `pricedZeroPlanAudit`。审计数组为空表示 Studio 返回零条，`null` 表示 Studio 没有提供该项。退出码 `0` 表示完成或已读取正常分析，`2` 表示部分完成、失败、暂停或待核对，`1` 表示脚本、连接或资料校验错误。

同场首次下载使用隐藏暂存目录保留可续传分片；下载器成功后，脚本核对 MP4、音视频包、容器与两轨时长，再把同目录的 `.mp4.part` 原子改名。允许的时长误差为 3 秒与源时长 2% 中的较小值。完整成片按账本复用。下载进程被强制终止且遗留 `transfer.lock` 时，应先确认对应的 Node、yt-dlp、FFmpeg 均已退出，再移除该场暂存目录中的锁。校验失败的文件保留为 `.part`，可移走核查后重取。

任务始终先查 `includeExisting=1`。已有正常分析直接汇总，只有部分历史成果时记为 `review-existing`。运行中的工程只轮询。启动请求发出前先写账本；响应丢失后只补查工程。下一次每日执行还会补查历史账本里未收到终态的已启动任务。人工确认暂停或中断且尚无正常话术或方案成果时，可执行：

```powershell
node scripts/daily-live/run.mjs --config $configFile --date $liveDate --resume
```

同一中断运行标识只接受一次续跑请求。费用不明、工程有多个匹配、共享结果读取异常或来源不唯一时，账本保留待核对信息。脚本不复制公司登录文件。共享目录初始化本身会由 Studio 写入目录标识，完整共享修订发布和飞书/企微通知需另行确认。
