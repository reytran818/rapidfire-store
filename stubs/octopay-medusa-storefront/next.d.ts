export declare function createOctoPayRouteHandlers(options: {
  backendUrl: string
  publishableKey: string
  onOrderPlaced?: (orderId: string) => void | Promise<void>
}): { GET: (request: Request) => Promise<Response>; POST: (request: Request) => Promise<Response> }
