// 渲染进程可调用的全部主进程接口。IPC 通道名 = `${namespace}.${method}`。
// 主进程中每个 namespace 由 src/main/api/<namespace>.ts 实现。
import type { AgentSetupState, AgentToolId } from './agent'
import type { BackdropRect } from './backdrop'
import type { AIProviderUpdate } from './aiProvider'
import type { CustomCssState } from './customCss'
import type { ManualAssignment, ManualAssignmentInput } from './manualAssignments'
import type { PlazaDetail, PlazaFields, PlazaItem, PlazaList } from './plaza'
import type { ThemeFields, ThemeItem, ThemeList } from './themes'
import type { AppearanceSettings, AuthorValue, WallpaperState, WallpaperImportResult, WallpaperRuntime } from './wallpaper'
import type {
  AddCourseInput,
  AiCheckPreview,
  AiCheckResult,
  AiFixCheck,
  AiFixResult,
  AppEvent,
  AssignmentInfo,
  AssignmentOverride,
  AutoRefreshState,
  ChangedFile,
  ClassmateFolder,
  CommitInfo,
  ConflictChoice,
  CourseClassmates,
  CourseDeadlineRule,
  ConflictState,
  CourseInspectResult,
  CourseStatus,
  LocalChanges,
  LocalFolderPlan,
  Memo,
  MemoImagesResult,
  MemoInput,
  MemoPrefs,
  MenuBarSettings,
  OpenTabs,
  ReadingPosition,
  FileContent,
  FileHistoryStep,
  FileNode,
  FileUndoResult,
  FolderScan,
  GitSource,
  ImportResult,
  MoveChoice,
  MoveResult,
  NotesFolder,
  RefreshState,
  ReminderSettings,
  RemoveResult,
  SettingsView,
  SshKeyInfo,
  SubmitResult,
  SyncResult,
  TeacherFeedback,
  TeacherFeedbackContent,
  TerminalSession,
  UpdateState
} from './types'

/** 第一次打开时的引导（见 main/core/guide.ts） */
export interface GuideState {
  /** 放过了（老用户第一次用这个版本时也是 false） */
  tourSeen: boolean
  /** 这次要自动放：还没放过，也没关掉自动放（E2E 默认关掉） */
  autoTour: boolean
}

export interface Api {
  wallpaper: {
    get(): Promise<WallpaperState>
    save(settings: AppearanceSettings): Promise<WallpaperState>
    edit(id: string, patch: {name?: string; hidden?: boolean; favorite?: boolean; values?: Record<string, AuthorValue>}): Promise<WallpaperState>
    remove(id: string): Promise<WallpaperState>
    import(folder: boolean): Promise<WallpaperImportResult>
    exportPreset(): Promise<boolean>
    importPreset(): Promise<WallpaperState>
    runtime(): Promise<WallpaperRuntime>
  }
  /** 自定义 CSS（外观壁纸 → 自定义 CSS）：存在 userData 的 custom-theme.css / custom-theme.json（见 main/core/customCss.ts） */
  customCss: {
    /** 存着的 CSS、开关；skipped = 这次启动时按住了 ⌥（这一次不加载） */
    get(): Promise<CustomCssState>
    /** 只改传了的项；CSS 超过 200 KB 时报错、不保存 */
    save(patch: { css?: string; enabled?: boolean }): Promise<CustomCssState>
    /** 选一个 .css 文件，换掉现在的 CSS 并存好（开关不动）；取消返回 null */
    importFile(): Promise<{ state: CustomCssState; name: string } | null>
    /** 把存着的 CSS 存成 .css 文件；取消返回 false */
    exportFile(): Promise<boolean>
  }
  app: {
    /** 同步所有课程（fetch + merge 课程库），然后为新的/变化的作业调用 DeepSeek 提取信息 */
    refreshAll(): Promise<SyncResult[]>
    getRefreshState(): Promise<RefreshState>
    /** 定时自动刷新：间隔和下一次的时间 */
    getAutoRefreshState(): Promise<AutoRefreshState>
    /** 只允许 http(s) 网页和 mailto 邮件链接（见 externalUrl.ts） */
    openExternal(url: string): Promise<void>
    /** 在 Finder 中打开课程仓库根目录 */
    revealReposRoot(): Promise<void>
    /**
     * 液态玻璃自动变色：这几块玻璃（CSS 像素的位置）边上那一圈现在的亮度（0–1，玻璃底色和后面的壁纸混在一起）。
     * 截不到窗口时返回 null；某一块不在窗口里时那一项是 null
     */
    sampleBackdrop(rects: BackdropRect[]): Promise<(number | null)[] | null>
    /** 弹出选择文件夹的对话框；取消返回 null */
    pickFolder(opts: { title: string; defaultPath?: string }): Promise<string | null>
    /** 可以一次选几个文件夹；取消返回 [] */
    pickFolders(opts: { title: string; defaultPath?: string }): Promise<string[]>
    /** 热更新：当前状态 */
    getUpdateState(): Promise<UpdateState>
    /** 热更新：立即检查（有新版本就在后台下载并校验） */
    checkForUpdates(): Promise<UpdateState>
    /** 重启以使用下载好的新版本（有未保存的修改时会先询问） */
    restartToUpdate(): Promise<void>
    /** 界面已正常显示：这个版本算启动成功（启动器据此决定是否回退） */
    reportReady(): Promise<void>
    /** 整台电脑多久没有键盘、鼠标操作了（毫秒）：焦点在 PDF 预览里时，实际用时靠它判断还在不在看 */
    idleMs(): Promise<number>
  }
  settings: {
    get(): Promise<SettingsView>
    setGitSource(source: GitSource): Promise<SettingsView>
    setIdentity(identity: { name: string; email: string }): Promise<SettingsView>
    /** 新课程的默认存放目录；null = 改回应用自带的位置。已添加的课程不动 */
    setReposRoot(path: string | null): Promise<SettingsView>
    /** 每隔多少分钟自动刷新一次（0 = 关闭）；改了马上按新的间隔重新排，不用重启 */
    setAutoRefresh(minutes: number): Promise<SettingsView>
    /** 修改当前 AI 供应商。apiKey: undefined = 不变，null = 清除；DeepSeek 官方只能改 Key 和模型 */
    setDeepseek(opts: AIProviderUpdate): Promise<SettingsView>
    /** 用当前供应商发一个和提取时同样方式的小请求 */
    testDeepseek(): Promise<{ ok: boolean; message: string }>
    /** 添加兼容 OpenAI 接口的供应商（如中转站）并切换过去 */
    addAiProvider(input: { name: string; baseUrl: string; apiKey?: string; model: string; jsonMode?: boolean }): Promise<SettingsView>
    selectAiProvider(id: string): Promise<SettingsView>
    /** 删除自定义供应商；删的是当前的就切回 DeepSeek 官方 */
    removeAiProvider(id: string): Promise<SettingsView>
    /** 列出可用模型：不传 baseUrl = 当前供应商；传 baseUrl = 还没保存的新供应商，这时必须带 apiKey */
    listAiModels(opts?: { providerId?: string; baseUrl?: string; apiKey?: string }): Promise<{ ok: boolean; models: string[]; message: string }>
    /** 截止提醒的开关和提前量（只改传了的项） */
    setReminders(patch: Partial<ReminderSettings>): Promise<SettingsView>
    /** 发一条测试提醒（第一次发通知时 macOS 会问要不要允许） */
    testReminder(): Promise<{ ok: boolean; message: string }>
    /** 菜单栏图标和 Dock 角标的开关（只改传了的项；只有 macOS 有用） */
    setMenuBar(patch: Partial<MenuBarSettings>): Promise<SettingsView>
  }
  /** 使用指南：第一次打开时的引导放过没有（存在 config.json） */
  guide: {
    state(): Promise<GuideState>
    /** 引导开始放了：之后不再自动放 */
    markTourSeen(): Promise<GuideState>
  }
  github: {
    /** 校验 Token（GET /user）后加密保存；无效则抛错 */
    setToken(token: string): Promise<SettingsView>
    /** 读取 `gh auth token` */
    importFromGh(): Promise<SettingsView>
    clearToken(): Promise<SettingsView>
  }
  ssh: {
    listKeys(): Promise<SshKeyInfo[]>
    /** null = 使用系统默认 ssh 行为（ssh-agent / 默认密钥） */
    useKey(privatePath: string | null): Promise<SettingsView>
    generateKey(): Promise<SettingsView>
    uploadKey(): Promise<{ ok: boolean; message: string; settingsUrl?: string }>
    test(): Promise<{ ok: boolean; message: string }>
  }
  courses: {
    list(): Promise<CourseStatus[]>
    inspect(originUrl: string): Promise<CourseInspectResult>
    add(input: AddCourseInput): Promise<CourseStatus>
    update(id: string, patch: { name?: string; upstreamUrl?: string | null }): Promise<CourseStatus>
    /** 这门课的默认截止时间（README 里没写截止时间的作业按它算）；null = 不要。改了发 assignments-changed */
    setDefaultDeadline(id: string, rule: CourseDeadlineRule | null): Promise<CourseStatus>
    remove(id: string, opts: { deleteLocal: boolean }): Promise<void>
    sync(id: string): Promise<SyncResult>
    /** 手动重试恢复应用自动暂存（stashPending）的未提交修改 */
    restoreStash(id: string): Promise<SyncResult>
    reveal(id: string): Promise<void>
    /** 选了文件夹之后这门课会怎么放（复用已有仓库 / 下载到这里），只检查不改动；target：要添加的作业库链接，或已有课程 */
    inspectFolder(target: { originUrl?: string; courseId?: string }, folder: string): Promise<LocalFolderPlan>
    /** 改成用电脑上已有的、同一个作业库的仓库（不搬文件）；仓库里 upstream 指向别处时要 replaceUpstream 确认 */
    relocate(id: string, folder: string, opts: { replaceUpstream?: boolean }): Promise<CourseStatus>
    /** 选的文件夹里有哪些作业库（文件夹本身是仓库就是它，否则看下面两层的子文件夹），各自是新课程、已添加课程换位置、已经在用还是不能用；只检查不改动 */
    scanFolders(folders: string[]): Promise<FolderScan>
  }
  /** 作业工作区里的终端（只支持 macOS）：每个作业一个，离开页面也在后台继续跑 */
  terminal: {
    /** 打开这个作业的终端：没有（或已经结束了）就在作业文件夹里启动登录 shell，有就接上它（带最近的输出） */
    open(key: string, size: { cols: number; rows: number }): Promise<TerminalSession>
    write(id: string, data: string): Promise<void>
    resize(id: string, cols: number, rows: number): Promise<void>
    /** 结束这个终端（连同里面在跑的程序） */
    close(id: string): Promise<void>
    /** 已经把这么多字符的输出画出来了（流量控制：没确认的太多时主进程先不读程序的输出） */
    ack(id: string, chars: number): Promise<void>
    /** 不再显示这个终端（收起面板、离开页面）：主进程不再等它确认 */
    detach(id: string): Promise<void>
  }
  assignments: {
    list(): Promise<AssignmentInfo[]>
    get(key: string): Promise<AssignmentInfo | null>
    /** 整体替换该作业的手动设置（不是合并）；传 {} 即清除所有手动设置 */
    setOverride(key: string, override: AssignmentOverride): Promise<AssignmentInfo>
    reextract(key: string): Promise<AssignmentInfo>
    /** 你自己的预计用时（分钟）；null = 清除，改回 AI 的预计 */
    setEstimate(key: string, minutes: number | null): Promise<AssignmentInfo>
    /** 在作业工作区里实际花的时间：累加 ms 毫秒（每次最多算 10 分钟），返回累计的毫秒数 */
    addTime(key: string, ms: number): Promise<number>
    /** AI 检查会发送哪些内容、发给哪个供应商（只查看，不发送） */
    checkPreview(key: string): Promise<AiCheckPreview>
    /** 记下 AI 检查（和一键订正）不发的文件和子文件夹（子文件夹以 / 结尾；整体替换，[] = 都发），返回新的「会发送的内容」 */
    setCheckExclude(key: string, exclude: string[]): Promise<AiCheckPreview>
    /** AI 对照作业要求检查你改过、新建的文本文件；consent = 同意把它们发送给当前供应商（第一次、换了供应商时必须） */
    check(key: string, opts: { consent?: boolean }): Promise<AiCheckResult>
    /** 取消进行中的 AI 检查（check 会以「已取消」失败） */
    cancelCheck(key: string): Promise<void>
    /** AI 一键订正：发送的内容、同意和 check 一样，check = 最近一次检查的结果；只列出要改的地方，不改文件 */
    fix(key: string, opts: { consent?: boolean; check?: AiFixCheck | null }): Promise<AiFixResult>
    /** 取消进行中的一键订正（fix 会以「已取消」失败） */
    cancelFix(key: string): Promise<void>
  }
  /** 备忘录（存在这台电脑上的 memos.json；每次有变化发 memos-changed） */
  memos: {
    /** 没完成的在前（按新建的先后），已完成的在后 */
    list(): Promise<Memo[]>
    /** 标题必填、最多 200 字，内容最多 2 万字；remindAt：带时区的 ISO 时间，null = 不提醒 */
    create(input: MemoInput): Promise<Memo>
    /** 只改传了的项；改了提醒时间就按新的时间重新提醒 */
    update(id: string, patch: Partial<MemoInput> & { done?: boolean }): Promise<Memo>
    /** 已经删掉了也算成功；删掉后一会儿之内可以 restore（撤销） */
    delete(id: string): Promise<void>
    /**
     * 撤销删除：放回删掉的那一条（同一个 id，原来的位置，图片、提醒、作业都在）；patch = 删的时候正在写、还没存的标题和备注。
     * 删掉一会儿之后就找不回来了（报错）
     */
    restore(id: string, patch: { title?: string; content?: string }): Promise<Memo>
    /** 加一张图片（粘贴、拖进来的）：只收 PNG / JPG / GIF / WebP，每张最多 20MB，每条最多 20 张；不收的报错说明原因 */
    addImage(id: string, fileName: string, data: Uint8Array): Promise<Memo>
    /** 「添加图片」：弹出选文件的对话框（只能选图片，可以选几张），选好的加到这条；取消返回 null */
    pickImages(id: string): Promise<MemoImagesResult | null>
    /** 删掉一张图片（已经删掉了也算成功）；一会儿之内可以 restoreImage（撤销） */
    deleteImage(id: string, name: string): Promise<Memo>
    /** 撤销删掉的图片：放回原来的位置；删掉一会儿之后就找不回来了（报错） */
    restoreImage(id: string, name: string): Promise<Memo>
    /** 备忘录的偏好（完成的要不要自动排到最下面） */
    prefs(): Promise<MemoPrefs>
    setAutoSort(on: boolean): Promise<MemoPrefs>
  }
  /** 「笔记」页的文件夹。里面的文件用 files / tabs / positions 的接口读写：courseId 传 NotesFolder.id，作业文件夹 dir 传 ''（整个笔记文件夹） */
  notes: {
    folder(): Promise<NotesFolder>
    /** 换成 path（已有的文件夹；null = 用回默认的），原来的文件夹不动；不合适的报错说明原因 */
    setFolder(path: string | null): Promise<NotesFolder>
    /**
     * 自动保存。id：NotesFolder.id；saved：编辑器上次读到、存好的内容。磁盘上已经不是它了（在别的程序、别的电脑上改过）：
     * 先把那一份另存在旁边（kept：它的路径），再写，两份都在
     */
    save(id: string, path: string, content: string, saved: string): Promise<{ kept: string | null }>
  }
  /** 手动添加的作业（存在这台电脑上的 manual-assignments.json；每次有变化发 manual-assignments-changed）。每一期的卡片由界面按当前时间算 */
  manual: {
    /** 新建的在前 */
    list(): Promise<ManualAssignment[]>
    /** 名称必填、最多 200 字，说明最多 2000 字；courseId：属于哪门课，null = 不属于任何课 */
    create(input: ManualAssignmentInput): Promise<ManualAssignment>
    /** 整体替换填的内容；改了循环规则就从现在开始重新算期 */
    update(id: string, input: ManualAssignmentInput): Promise<ManualAssignment>
    /** 已经删掉了也算成功 */
    delete(id: string): Promise<void>
    /** 完成 / 撤销完成某一期（cycle：卡片上的 cycle） */
    setDone(id: string, cycle: string, done: boolean): Promise<ManualAssignment>
    /** 「打开」：在这门课的作业库里建好这个作业的文件夹（第一次；放一个 README.md），返回在哪门课、哪个文件夹（界面打开作业工作区） */
    openFolder(id: string): Promise<{ courseId: string; dir: string }>
    /** 已经建好的文件夹的提交状态（manualId = 哪个手动作业）；不在 assignments.list 里 */
    folders(): Promise<AssignmentInfo[]>
  }
  /**
   * 作业广场（#40）：大家分享的手动作业，放在一个公开的 GitHub 仓库里（一条 = 一个 issue）。读不用 Token；发布、评论、提出异议、处理异议要 Token。
   * 拉取的（和自己发布的）手动作业和那条连着：读到那条改过了就跟着改（发 manual-assignments-changed）
   */
  plaza: {
    /** 作业广场上的作业（新发布的在前）：30 秒内读过的直接用（没 Token 时 5 分钟）；force = 马上重新读（有 Token 时没变不算 GitHub 的请求次数） */
    list(opts?: { force?: boolean }): Promise<PlazaList>
    /** 一条作业的详情和讨论（评论、异议和处理结果）：15 秒内读过的直接用（没 Token 时 5 分钟） */
    detail(number: number, opts?: { force?: boolean }): Promise<PlazaDetail>
    /** 把一个手动作业发布到作业广场；发布后它和那条连着。属于某门课时科目是那门课，不属于任何课时要给 subject（自己填的科目名，如 语文） */
    publish(manualId: string, opts?: { subject?: string }): Promise<PlazaItem>
    /** 拉取到自己的看板：新建一个和这条连着的手动作业；已经拉取过的报错（不用 Token） */
    pull(number: number): Promise<ManualAssignment>
    comment(number: number, text: string): Promise<PlazaDetail>
    /** 删掉讨论里的一条（commentId = 评论的 id）：自己发的评论、自己还没处理的异议（撤回）；管理员什么都能删。已经不在了也算成功 */
    deleteComment(number: number, commentId: number): Promise<PlazaDetail>
    /** 提出异议：改成 fields（名称、说明、截止时间）+ 理由。seen：打开表单时的内容（这期间又改过时只提自己改了的那几项） */
    object(number: number, input: { fields: PlazaFields; reason: string; seen?: PlazaFields }): Promise<PlazaDetail>
    /**
     * 发布的人或管理员通过 / 拒绝一条异议（objection = 那条评论的 id；通过时作业改成异议里的内容）。
     * seen：界面上看到的异议内容；提出的人刚改过（和重新读到的不一样）时报错，不处理
     */
    decide(number: number, objection: number, approve: boolean, seen: PlazaFields): Promise<PlazaDetail>
    /** 发布的人或管理员直接修改 */
    edit(number: number, fields: PlazaFields): Promise<PlazaDetail>
    /** 发布的人或管理员从作业广场删掉；拉取了的同学看板上的那份还在，只是不再跟着改；自己看板上的那份不再连着（能重新发布） */
    close(number: number): Promise<void>
  }
  /**
   * 主题工坊（#46）：大家分享的自定义 CSS 主题，放在一个公开的 GitHub 仓库里（一个 = 一个 issue，👍 = reaction）。读、套用不用 Token；发布、点 👍 要 Token；
   * 更新、删除 = 发布的人或管理员。CSS 发布时和套用时都按自定义 CSS 的规则检查（大小、不能引用网上的地址）
   */
  themes: {
    /** 主题（👍 多的在前）：30 秒内读过的直接用（没 Token 时 5 分钟）；force = 马上重新读 */
    list(opts?: { force?: boolean }): Promise<ThemeList>
    /** 一个主题的 CSS（套用时）；不能用时报错 */
    css(number: number): Promise<string>
    /** 发布：名称、介绍、CSS（最多 60 KB） */
    publish(input: ThemeFields & { css: string }): Promise<ThemeItem>
    /** 发布的人或管理员更新名称、介绍；css 不传时 CSS 不变 */
    edit(number: number, input: ThemeFields & { css?: string }): Promise<ThemeItem>
    /** 发布的人或管理员删掉；已经套用了的不受影响 */
    close(number: number): Promise<void>
    /** 点 👍 / 取消；返回点完之后的这个主题 */
    like(number: number, liked: boolean): Promise<ThemeItem>
  }
  /**
   * 老师的评语（只读）：老师推到你作业库里的评语文件。每次获取更新之后检查，有变化发 feedback-changed；
   * 看过、提示过哪个版本存在这台电脑上的 feedback.json。内容读的是作业库上的版本，不改动你电脑上的文件夹
   */
  feedback: {
    /** 所有课程的评语（新的在前），带着看过、提示过没有 */
    list(): Promise<TeacherFeedback[]>
    /** 读一份评语（作业库上现在的版本；返回的 blob 是读到的版本） */
    read(courseId: string, path: string): Promise<TeacherFeedbackContent>
    /** 看过了这个版本（同时算提示过） */
    markSeen(courseId: string, path: string, blob: string): Promise<void>
    /** 提示过这些版本（弹窗里列出来了）：之后不再弹 */
    markNotified(items: { courseId: string; path: string; blob: string }[]): Promise<void>
  }
  /** 同学的提交情况（只读，数据来自 GitHub 接口；需要 GitHub Token） */
  classmates: {
    /** 各门课的结果：立即返回缓存；过期（30 分钟）或还没查过的在后台重新查，查完发 classmates-changed */
    overview(): Promise<CourseClassmates[]>
    /** 马上重新查（不传 = 所有课程），查完返回所有课程的结果 */
    refresh(courseId?: string): Promise<CourseClassmates[]>
    /** 某位同学的作业库里这个作业文件夹下的文件 */
    files(courseId: string, login: string, dir: string): Promise<ClassmateFolder>
    /** 读同学的一个文件：文本返回内容；二进制只给大小（图片 / PDF 用 toClassmateFileUrl 的地址显示） */
    read(courseId: string, login: string, path: string): Promise<FileContent>
    /** 预览同学的图片 / PDF 之前先下载好（之后预览地址直接用下载好的内容）；返回大小，下载失败抛出中文说明 */
    prepare(courseId: string, login: string, path: string): Promise<{ size: number }>
    /** 不再等 read / prepare 的这个文件了（换了文件、关了弹窗）：主进程不再下载它（页面上还在显示的同一张图照样下载完），那次调用不用管它的结果 */
    cancel(courseId: string, login: string, path: string): Promise<void>
  }
  /**
   * 作业工作区里打开过的标签（每个作业一份）：只记在主进程的内存里，回到作业、关了窗口再打开（macOS）、重新加载页面都还在；
   * 退出应用（⌘Q、重启以更新）就忘了，不写到磁盘
   */
  tabs: {
    /** key = `${courseId}/${dir}`；没记着返回 null */
    get(key: string): Promise<OpenTabs | null>
    /** 记下这个作业现在打开的标签（分成两栏时带上 groups / focused）；一个标签都没有 = 不再记（下次进来打开作业 README） */
    set(key: string, tabs: OpenTabs): Promise<void>
  }
  /**
   * 作业工作区里每个文件读到哪了（每门课一份，按文件在仓库里的路径）：和 tabs 一样只记在主进程的内存里，
   * 切标签、关了标签再打开、回到作业、关了窗口再打开（macOS）、重新加载页面都还在；退出应用就忘了，不写到磁盘
   */
  positions: {
    /** 这门课记着的所有文件（路径 → 位置） */
    get(courseId: string): Promise<Record<string, ReadingPosition>>
    /** 记下这几个文件现在的位置（null = 不再记）；每门课只留最近记的 200 个 */
    set(courseId: string, changes: Record<string, ReadingPosition | null>): Promise<void>
    /** 文件或文件夹改了名、挪了地方：记着的位置跟过去 */
    rename(courseId: string, from: string, to: string): Promise<void>
    /** 文件或文件夹删掉了：它和它下面的文件都不再记 */
    forget(courseId: string, path: string): Promise<void>
  }
  files: {
    tree(courseId: string, dir: string): Promise<FileNode>
    read(courseId: string, path: string): Promise<FileContent>
    write(courseId: string, path: string, content: string): Promise<void>
    /**
     * 文件栏里的操作（新建、重命名、删除、移动、复制进来）都只能在作业文件夹 dir 里，做好后记到这份作业的撤销历史里（最近 20 步，只记在主进程的内存里，退出应用就没了）：
     * ⌘Z / 提示里的「撤销」用 undo 撤销、⇧⌘Z 用 redo 重做。删掉的、替换掉的先放在应用数据目录里，不再能撤销时才移到废纸篓
     */
    create(courseId: string, path: string, type: 'file' | 'dir', dir: string): Promise<void>
    rename(courseId: string, from: string, to: string, dir: string): Promise<void>
    /** 文件栏里删除（不再问）：一次删几项算一步；删不了的说原因，别的照常删 */
    remove(courseId: string, input: { dir: string; paths: string[] }): Promise<RemoveResult>
    /**
     * 文件树里拖动移动：把 paths（文件、文件夹）移到 dest 文件夹里，都只能在作业文件夹 dir 里。不跟随符号链接，已经在 dest 里的不动。
     * 和 dest 里已有的重名时先一项都不移动、返回 conflicts，问过用户后带上 resolutions（按要移动的项目）再调一次。
     * 替换掉的先放着：撤销时连同移动了的一起放回原处
     */
    move(courseId: string, input: { dir: string; paths: string[]; dest: string; resolutions?: Record<string, MoveChoice> }): Promise<MoveResult>
    /** 这份作业的撤销历史：接下来撤销 / 重做的是哪一步（没有是 null） */
    history(courseId: string, dir: string): Promise<{ undo: FileHistoryStep | null; redo: FileHistoryStep | null }>
    /** 撤销最近的一步（id = history 里看到的那一步，已经不是最近的一步了就不做）；做不了的项目说原因，别的照常撤销 */
    undo(courseId: string, dir: string, id: string): Promise<FileUndoResult>
    /** 重做最近撤销的一步（同 undo） */
    redo(courseId: string, dir: string, id: string): Promise<FileUndoResult>
    /** 图片存到 `<作业文件夹>/assets/`，返回相对于 md 文件所在目录的路径 */
    saveImage(courseId: string, mdPath: string, fileName: string, data: Uint8Array): Promise<{ relativePath: string; path: string }>
    /**
     * 没有本地路径的文件（截图、从网页拖进来的图片等）按内容存到 destDir（在作业文件夹 dir 里），重名改名为「名字（2）.png」。
     * 有本地路径的文件和文件夹走 bridge.importFiles（路径只由 preload 从 File 取得，这里没有按路径复制的接口）
     */
    importData(courseId: string, destDir: string, fileName: string, data: Uint8Array, dir: string): Promise<ImportResult>
    /**
     * 右键「添加到 .gitignore」：在仓库根目录的 .gitignore 里加一条只匹配这个文件 / 文件夹的规则（提交作业时一起提交）。
     * already：本来就被忽略了，没有加；已经提交过的文件不能忽略（报错说明）
     */
    addToGitignore(courseId: string, path: string): Promise<{ already: boolean }>
    reveal(courseId: string, path: string): Promise<void>
    openExternal(courseId: string, path: string): Promise<void>
  }
  git: {
    /** 全仓库的未提交改动；inAssignment 标记是否位于 dir 内 */
    changes(courseId: string, dir?: string): Promise<ChangedFile[]>
    /** 课程卡片上点开看：改了还没提交的文件、我还没推送的提交（各有条数上限） */
    localChanges(courseId: string): Promise<LocalChanges>
    /** add + commit 选中的路径（--only 语义），然后 push */
    submit(courseId: string, input: { paths: string[]; message: string }): Promise<SubmitResult>
    /** 重试推送尚未推送的提交 */
    push(courseId: string): Promise<SubmitResult>
    log(courseId: string, opts: { dir?: string; path?: string; limit?: number }): Promise<CommitInfo[]>
    /** git revert 一个"我的"非合并提交，然后 push */
    revertCommit(courseId: string, sha: string): Promise<SubmitResult>
    fileAt(courseId: string, sha: string, path: string): Promise<FileContent>
    /**
     * 把文件恢复成某个版本的内容，作为未提交改动留在工作区。
     * path = 该版本中的路径（文件后来改过名时是旧路径，取自 CommitInfo.files）；targetPath = 写回的位置，默认同 path。
     * 目标文件有未提交改动时，先备份到应用数据目录 backups/ 下。
     */
    restoreFile(courseId: string, sha: string, path: string, targetPath?: string): Promise<void>
    /** 丢弃未提交改动（已跟踪文件恢复到 HEAD，未跟踪文件移到废纸篓） */
    discard(courseId: string, paths: string[]): Promise<void>
  }
  /**
   * 设置页「AI 工具接入」（见 main/core/agentSetup.ts）：命令行工具 springsense 放进 PATH、一键添加到 Claude Code / Cursor / Codex。
   * 只在点了按钮时才改别的工具的配置文件（先备份）；做完都返回最新的状态
   */
  agent: {
    state(): Promise<AgentSetupState>
    /** 放进 PATH 里第一个自己能写的文件夹（~/.local/bin、Homebrew 的 bin…） */
    installCli(): Promise<AgentSetupState>
    /** 没有能直接写的：用管理员权限放到 /usr/local/bin（macOS 弹出系统的密码框） */
    installCliAdmin(): Promise<AgentSetupState>
    uninstallCli(): Promise<AgentSetupState>
    addTool(tool: AgentToolId): Promise<AgentSetupState>
    removeTool(tool: AgentToolId): Promise<AgentSetupState>
  }
  conflicts: {
    get(courseId: string): Promise<ConflictState | null>
    versions(courseId: string, path: string): Promise<{ mine: FileContent | null; incoming: FileContent | null; working: FileContent | null }>
    resolve(courseId: string, path: string, choice: ConflictChoice): Promise<ConflictState>
    /** 用户手动编辑（去掉冲突标记）后标记为已解决 */
    markResolved(courseId: string, path: string): Promise<ConflictState>
    /** 全部解决后完成合并（merge: commit；stash: 恢复为未提交改动并删除暂存） */
    complete(courseId: string): Promise<SyncResult>
    /** 仅 merge 类型可放弃 */
    abort(courseId: string): Promise<SyncResult>
  }
}

export type ApiNamespace = keyof Api

/** preload 暴露在 window.bridge 上的底层接口 */
export interface Bridge {
  invoke(channel: string, ...args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string; detail?: string }>
  onEvent(listener: (event: AppEvent) => void): () => void
  /** 渲染进程中拖入的 File 对象的本地路径 */
  pathForFile(file: File): string
  /**
   * 把拖进来 / 粘贴的本地文件和文件夹复制到课程仓库的 destDir（结果是 ImportResult）。路径由 preload 从 File 取得：
   * 渲染进程只能交出用户真的拖进来、粘贴的 File，不能自己指定复制电脑上的哪个文件。dir：作业文件夹（destDir 在它里面，复制进来的记到它的撤销历史里）
   */
  importFiles(courseId: string, destDir: string, files: File[], dir: string): ReturnType<Bridge['invoke']>
  /** 告诉主进程当前是否有未保存的编辑（关闭窗口/退出时据此询问） */
  setUnsaved(unsaved: boolean): void
  /** 编辑器里有没保存的修改的是哪些文件（AI 工具不改、不提交它们，见 main/core/agentOps.ts） */
  setUnsavedFiles(files: { courseId: string; path: string }[]): void
  /** 主进程在关闭前请求"全部保存"；handler 返回是否全部保存成功 */
  onSaveAllRequest(handler: () => Promise<boolean>): () => void
}
