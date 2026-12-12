// AI 检查（和一键订正共用）发哪些文件：默认都发，你取消勾选的按作业记在设置里（exclude）。主进程按它跳过文件，渲染进程按它画勾选框、算勾上 / 取消之后的新列表。
// exclude 的一项是一个文件的完整路径（如 report-01/Topic 1.md），或一个子文件夹（以 / 结尾，如 report-01/code/：里面的文件，包括以后新建的，都不发）

/** 这个文件被你取消勾选了：它本身，或它所在的子文件夹 */
export function isExcluded(exclude: readonly string[], path: string): boolean {
  return exclude.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e))
}

/** 作业文件夹里第一层子文件夹（以 / 结尾，如 report-01/code/）；直接在作业文件夹里的文件为 null */
export function topFolder(path: string, dir: string): string | null {
  const rest = path.slice(dir.length + 1)
  const slash = rest.indexOf('/')
  return slash > 0 ? `${dir}/${rest.slice(0, slash + 1)}` : null
}

/**
 * 勾上 / 取消勾选一个文件。folder：它所在的第一层子文件夹和里面能勾选的所有文件（直接在作业文件夹里的文件不传）：
 * 整个文件夹取消了、又勾上其中一个时，其余的逐个记上；一个一个取消到整个文件夹都取消了时，记成这个文件夹（以后新建的也不发）
 */
export function setFileIncluded(exclude: readonly string[], path: string, include: boolean, folder?: { prefix: string; files: readonly string[] }): string[] {
  if (include) {
    if (folder && exclude.includes(folder.prefix))
      return [...exclude.filter((e) => e !== folder.prefix), ...folder.files.filter((f) => f !== path && !exclude.includes(f))]
    return exclude.filter((e) => e !== path)
  }
  if (isExcluded(exclude, path)) return [...exclude]
  const next = [...exclude, path]
  if (folder && folder.files.every((f) => isExcluded(next, f))) return setFolderIncluded(next, folder.prefix, false)
  return next
}

/** 勾上 / 取消整个子文件夹（prefix 以 / 结尾）：里面逐个记着的都去掉，取消时记上这个文件夹 */
export function setFolderIncluded(exclude: readonly string[], prefix: string, include: boolean): string[] {
  const rest = exclude.filter((e) => !e.startsWith(prefix))
  return include ? rest : [...rest, prefix]
}
