/** The most bytes of one image attachment to an agent chat: 5.5 MiB. An image is sent inline as base64, which grows by
 *  4/3, and a replayed `user_message_chunk` carries it in one JSON-RPC line that the incoming limit
 *  (`JSONRPC_LINE_MAX_CHARS`, 8 MiB) refuses: 5.5 MiB encodes to about 7.3 MiB, leaving room for the line around it. The Host
 *  (command.ts) and the renderer (agentAttach.ts) both use this one number. */
export const ACP_IMAGE_MAX_BYTES = 5_767_168

/** The most bytes of all the images of one send to an agent chat: 20 MiB (about 26.7 MiB as base64 in one prompt), the
 *  same as the app's `conversation.attach` cap. The renderer sends an image past it as a link to its saved copy; the
 *  Host refuses a send past it (ATTACHMENTS_TOO_LARGE) as defence. */
export const ACP_IMAGES_TOTAL_MAX_BYTES = 20 * 1024 * 1024
