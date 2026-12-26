import net from 'node:net'

/** Whether another program holds `port` at `listen`, found by listening there for a moment (remote logs and diagnosis
 *  design §5.9). Any other reason it cannot be listened on is not this question's. */
export function portTaken(listen: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRINUSE'))
    server.listen({ host: listen, port, exclusive: true }, () => server.close(() => resolve(false)))
  })
}
