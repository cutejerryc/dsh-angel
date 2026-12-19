// Ported from cherryX devtools/dsh-guard (prompt C session).
// Minimal ambient declarations for the DeepSeek Harness runtime packages; these
// imports are resolved by the dsh profile loader at runtime (not from npm).

declare module '@deepseek-ai/dsh-llm' {
  export function createUserMessage(input: { content: unknown[]; source: Record<string, unknown> }): any
}

declare module '@deepseek-ai/schemastery' {
  interface Schema<T = unknown> {
    default(value: unknown): Schema<T>
    required(): Schema<T>
  }
  const z: {
    object(shape: Record<string, Schema<any>>): Schema<any>
    boolean(): Schema<boolean>
    string(): Schema<string>
    number(): Schema<number>
    array(item: Schema<any>): Schema<any[]>
  }
  export default z
}

declare module '@deepseek-ai/cordis' {
  export interface Context {
    on(name: string, listener: (...args: any[]) => any): any
  }
}
