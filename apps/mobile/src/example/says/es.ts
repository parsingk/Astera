import type { ExampleKey } from './index'

export const es: Record<ExampleKey, string> = {
  'pc': 'PC de ejemplo',
  'account.claude': 'Personal',
  'account.codex': 'Trabajo',
  'reply': 'Esta conversación es un ejemplo. Cuando conectes tu PC, aquí responderá el Claude o el Codex que tengas en él.',
  'check.test': 'Pruebas',
  'check.types': 'Comprobación de tipos',

  'ask.title': 'Rediseñar la página de producto',
  'ask.about': 'Que sea más fácil elegir opciones en la página de producto.',
  'ask.task': 'Decidir cómo se eligen las opciones',
  'ask.question': '¿Cómo mostramos las opciones en el móvil?',
  'ask.sheet': 'En un panel desde abajo',
  'ask.inline': 'Desplegadas en la página',
  'ask.both': 'Hacer las dos y comparar',
  'ask.report': 'He creado el selector de opciones de la página de producto y he añadido pruebas.',

  'logs.title': 'Ordenar los errores de pago',
  'logs.task': 'Reunir los registros y agruparlos por causa',
  'logs.why': 'Guarda en un archivo los errores de pago de los últimos 7 días.',
  'logs.me': 'Reúne los errores de pago recientes y agrúpalos por causa.',
  'logs.ai': 'Primero guardaré en un archivo los registros de los últimos 7 días y después los agruparé por causa.',
  'logs.done': 'He agrupado 42 errores de pago por causa.\n\n| Causa | Total |\n|---|--:|\n| Límite de la tarjeta superado | 25 |\n| Tiempo de espera agotado | 11 |\n| Número de tarjeta incorrecto | 6 |\n\nTodos los tiempos de espera agotados ocurrieron el martes pasado por la tarde.',
  'logs.declined': 'No he guardado los registros. He usado solo la lista de errores que ya existía. La causa más frecuente es el límite de la tarjeta superado.',

  'run.title': 'Cancelación de pedidos',
  'run.about': 'Que los clientes puedan cancelar un pedido por su cuenta antes de que se envíe.',
  'run.first': 'Revisar el flujo actual de pedidos',
  'run.second': 'Crear la API de cancelación',
  'run.third': 'Añadir un botón para cancelar',
  'run.report': 'He descrito en `docs/orders.md` cómo cambia el estado de un pedido. La cancelación debe ir en `src/orders/cancel.ts`.',
  'cancel.me': 'Haz que los clientes puedan cancelar un pedido por su cuenta antes de que se envíe. Las pruebas actuales deben seguir pasando.',
  'cancel.plan': 'Primero comprobaré el estado del pedido y solo permitiré cancelarlo antes del envío.',
  'cancel.now': 'Si el pedido ya se ha enviado, cancelar devuelve `409`. Ahora estoy ejecutando las pruebas.',

  'failed.title': 'Reducir las imágenes de producto',
  'failed.task': 'Convertir a WebP',
  'failed.report': 'He añadido el código que convierte las imágenes de producto a WebP. Todavía fallan 2 pruebas: los PNG transparentes y las imágenes que ya son pequeñas no deben convertirse.',
  'failed.fixed': 'Los PNG transparentes y las imágenes que ya son pequeñas ahora se quedan como están. Las 9 pruebas pasan.',
  'failed.one': 'deja igual un PNG transparente',
  'failed.two': 'no vuelve a comprimir una imagen pequeña',

  'film.title': 'Vídeo de producto',
  'film.task': 'Hacer un vídeo de 5 segundos y una portada',
  'film.report': 'He hecho un vídeo de 5 segundos y una imagen de portada. El vídeo empieza con un amanecer y la portada es su última escena.\n\nPuedes cambiar la duración con `seconds` en `src/video.tsx`.',

  'deploy.title': 'Pasos de despliegue',
  'deploy.me': 'Explica los pasos para desplegar este repositorio.',
  'deploy.ai': 'Son tres pasos.\n\n1. `npm run build` lo compila.\n2. `npm run package` crea el instalador.\n3. `npm run deploy` lo despliega.\n\nHay un problema: si la compilación falla, el siguiente paso se ejecuta igualmente. ¿Lo corrijo también?'
}
