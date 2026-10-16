/** 尚未实现的 namespace 占位：任何方法调用都抛"未实现" */
export function notImplemented<T extends object>(ns: string): T {
  return new Proxy({} as T, {
    get: (_t, method) => async () => {
      throw new Error(`${ns}.${String(method)} 尚未实现`)
    }
  })
}
