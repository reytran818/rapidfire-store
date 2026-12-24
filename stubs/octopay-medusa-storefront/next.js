const unavailable = async () => new Response(null, { status: 404 })
export const createOctoPayRouteHandlers = () => ({ GET: unavailable, POST: unavailable })
