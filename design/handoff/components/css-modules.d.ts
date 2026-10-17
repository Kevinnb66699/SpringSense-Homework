// 程序里 electron-vite 的 vite/client 类型已经声明了 *.module.css；这里单独声明，方便这个文件夹独立做类型检查。
declare module '*.module.css' {
  const classes: Readonly<Record<string, string>>
  export default classes
}
