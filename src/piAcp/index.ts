// The program a chat with Pi runs (core/acp/piAdapter.ts): pi-acp, bundled, so nothing has to be installed beside Pi.
// Importing it starts it. It starts Pi when the first session opens, which is after the line below has run.
import 'pi-acp'

// Told to Electron's program so that it would be node. Neither Pi nor a command Pi runs is to take it for itself
delete process.env.ELECTRON_RUN_AS_NODE
