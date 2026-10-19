/** Updates target one saved provider. Activation is always an explicit action. */
export interface AIProviderUpdate {
  apiKey?: string | null
  model?: string
  baseUrl?: string
  name?: string
  providerId?: string
  createProvider?: boolean
  removeProvider?: string
  activateProvider?: string
  jsonMode?: boolean
}
