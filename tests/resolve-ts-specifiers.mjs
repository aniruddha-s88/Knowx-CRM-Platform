import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

export async function resolve(specifier, context, nextResolve) {
  if (!specifier.startsWith('.') || !specifier.endsWith('.js') || !context.parentURL?.startsWith('file:')) {
    return nextResolve(specifier, context)
  }

  const sourceUrl = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL)
  try {
    await access(fileURLToPath(sourceUrl))
    return { url: sourceUrl.href, shortCircuit: true }
  } catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error
    return nextResolve(specifier, context)
  }
}
