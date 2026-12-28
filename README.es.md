<div align="center">

<img src="assets/banner.jpg" width="640" alt="Astera: build beyond the stars" />

**Mantén a tus agentes de programación trabajando mientras no estás.**

**Guía: [astera.run](https://astera.run)**

[![CI](https://github.com/parsingk/Astera/actions/workflows/ci.yml/badge.svg)](https://github.com/parsingk/Astera/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/parsingk/Astera?logo=github)](https://github.com/parsingk/Astera/releases/latest)
[![License](https://img.shields.io/github/license/parsingk/Astera?color=blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-555)

[Guía](https://astera.run) · [Descargar](#instalación) · [Qué hace](#qué-hace) · [Documentación](#documentación) · [Reportar un error](https://github.com/parsingk/Astera/issues/new)

[English](README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · **Español**

<img src="assets/hero.jpg" width="960" alt="Astera ejecutando cuatro sesiones en una ventana en una cuadrícula 2x2 (tres de Claude Code y una de Codex, sobre dos cuentas de Claude y una de Codex), con las cuentas y el historial del proyecto en la barra lateral" />

</div>

## Agentes compatibles

<div align="center">
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/claude-code.svg" width="48" height="48" alt="" /><br /><b>Claude Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/codex.svg" width="48" height="48" alt="" /><br /><b>Codex</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/antigravity.svg" width="48" height="48" alt="" /><br /><b>Antigravity</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/opencode.svg" width="48" height="48" alt="" /><br /><b>OpenCode</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/copilot.svg" width="48" height="48" alt="" /><br /><b>GitHub Copilot</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/grok-build.svg" width="48" height="48" alt="" /><br /><b>Grok Build</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/kimi-code.svg" width="48" height="48" alt="" /><br /><b>Kimi Code</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/qwen-code.svg" width="48" height="48" alt="" /><br /><b>Qwen Code</b></td>
</tr>
</table>
<table>
<tr>
<td align="center" valign="top" width="160"><img src="assets/agents/pi.svg" width="48" height="48" alt="" /><br /><b>Pi</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/deepseek-harness.svg" width="48" height="48" alt="" /><br /><b>DeepSeek Harness</b></td>
<td align="center" valign="top" width="160"><img src="assets/agents/hermes-agent.svg" width="48" height="48" alt="" /><br /><b>Hermes Agent</b></td>
</tr>
</table>

<sub><a href="docs/usage-guide.md#what-each-agent-supports">Qué admite cada agente</a></sub>

</div>

Astera es una aplicación de escritorio para tus agentes de programación: Claude Code, Codex, Google Antigravity,
OpenCode y siete más. Pone muchas sesiones una al lado de otra, pasa una sesión de Claude Code o de Codex a tu siguiente cuenta cuando
alcanza un límite de uso, ejecuta Jobs de varios pasos entre agentes y los comprueba hasta que pasan, y mantiene el
trabajo en marcha cuando cierras la ventana. También abre proyectos que están en otro ordenador.

## Instalación

Descarga la última versión desde **[Releases](https://github.com/parsingk/Astera/releases/latest)**:

| Sistema | Archivo |
|---|---|
| Windows 10 u 11 | `astera-<version>-setup.exe` |
| macOS 13 (Ventura) o posterior | `astera-<version>-universal.dmg` |
| Ubuntu 22.04 / Debian 12 o posterior | `astera-<version>-x86_64.AppImage` o `astera-<version>-amd64.deb` |
| Servidor Linux sin escritorio | `astera-host_<version>_amd64.deb` o `astera-host-<version>-linux-x64.tar.gz` ([cómo instalarlo](docs/remote-runtime.md#install-on-a-server-with-no-desktop)) |

Astera ejecuta tus agentes de programación, no los sustituye, así que pon al menos uno en tu `PATH`:
[Claude Code](https://claude.com/claude-code), la CLI de Codex, Google Antigravity, GitHub Copilot, Grok
Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent u OpenCode. Puedes usar varias cuentas con todos menos OpenCode; el paso a la siguiente cuenta al alcanzar un límite de uso es solo para Claude Code y Codex. La
[guía de uso](docs/usage-guide.md#what-each-agent-supports) dice qué admite cada agente. Una vez instalada, la
aplicación se actualiza sola en Windows, y en macOS desde la 1.5.6.

- **macOS:** firmada y notarizada desde la 1.5.6. Un Mac con la 1.5.5 o anterior pasa a la 1.5.6 a mano una sola vez:
  la aplicación ofrece la instalación manual cuando se rechaza su actualización, o vuelve a descargar el dmg.
- **Windows:** SmartScreen puede advertirte en el primer arranque. Pulsa **Más información → Ejecutar de todas formas**.
  Consulta la [política de firma de código](docs/code-signing.md).
- **Linux:** dale al AppImage el bit de ejecución con `chmod +x astera-<version>-x86_64.AppImage`, o instala el deb con
  `sudo apt install ./astera-<version>-amd64.deb` para que lleguen también sus dependencias.

## Qué hace

Cada nombre enlaza con la página que lo explica paso a paso; la mayoría están en la [guía](https://astera.run/guide.html) (en inglés).

### Sesiones y cuentas

| | |
|---|---|
| [Terminal o chat](https://astera.run/guide.html#sessions) | Sesiones en paneles divididos, cada una abierta como la terminal del propio agente o como chat |
| [Varias cuentas](https://astera.run/guide.html#accounts) | Varias cuentas de todos los agentes menos OpenCode, cada una aislada en su propia carpeta (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`). Cuando una sesión de Claude Code o Codex alcanza un límite de uso, Astera lee la hora de reinicio y continúa la conversación en la siguiente cuenta |
| [Reanudación inteligente](https://astera.run/guide.html#smart-resume) | Empieza esa siguiente sesión desde un punto de control compacto en lugar de volver a cargar toda la conversación. Desactivada por defecto |
| [Otros agentes](docs/usage-guide.md#use-the-other-agents) | Las sesiones de Antigravity, Copilot, Grok Build, Kimi Code, Qwen Code, Pi, DeepSeek Harness, Hermes Agent y OpenCode se abren igual, con su propio inicio de sesión, y el Historial muestra sus conversaciones anteriores. La [lista de agentes](docs/usage-guide.md#check-your-agents-in-the-agent-list) indica qué agentes están instalados y listos |
| [Perfiles de modelo](docs/usage-guide.md#start-opencode-on-a-model-profile) | Inicia OpenCode con un modelo de Ollama |
| [MCP & Skills](https://astera.run/guide.html#mcp-skills) | Configura una vez los servidores MCP y las skills, y compártelos entre tus cuentas |
| [Perfiles de agente](https://astera.run/guide.html#agent-profiles) | Pon nombre a una forma de trabajar: las cuentas por las que rotar, los servidores MCP compartidos que dejar fuera y cómo se comprueban los permisos |

<div align="center">
<img src="assets/conversation.jpg" width="820" alt="Las mismas cuatro sesiones vistas como chats en una cuadrícula de 2x2: tres de Claude Code y una de Codex, en dos cuentas de Claude y una de Codex, cada panel con su propio cuadro de mensaje, modelo y esfuerzo de razonamiento, y las cuentas y el historial del proyecto en la barra lateral" />
<img src="assets/rolling-demo.gif" width="820" alt="Grabación de pantalla: una sesión alcanza su límite, Astera cambia a la siguiente cuenta con la misma conversación restaurada y, cuando no queda ninguna, indica a qué hora se reanudará" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-demo-rolling.mp4">▶ Grabación completa (28s)</a></p>
</div>

### Jobs

| | |
|---|---|
| [Jobs](https://astera.run/guide.html#jobs) | Un grafo de tareas dependientes que se ejecutan con Claude Code o con Codex, con compilaciones, pruebas y revisiones cruzadas entre proveedores como comprobaciones de finalización. Con **Corregir automáticamente hasta superar las comprobaciones** activado, una comprobación fallida vuelve al trabajador para que la repare, hasta que pasa o se alcanza el límite de reintentos |
| [Del issue al pull request](https://astera.run/guide.html#github-lifecycle) | Empieza un Job desde un issue de GitHub y Astera lo lleva hasta un pull request con el CI en verde y una revisión sin nada que lo bloquee. La fusión sigue siendo decisión tuya |
| [Orquestación](https://astera.run/guide.html#orchestration) | Pásale el objetivo a un agente con la skill `astera-orchestration` y deja que coordine a los trabajadores |
| [Revisores y otros agentes](https://astera.run/guide.html#reviewers) | Elige, para toda la aplicación, qué agente revisa el trabajo y encarga una tarea a un agente que hayas registrado, como OpenCode ([trabajadores externos](https://astera.run/guide.html#acp-workers)) |
| [Varios ordenadores](docs/remote-runtime.md#use-it-from-the-astera-app) | Reparte las tareas de un mismo Job entre este ordenador y los que tengas emparejados. Cada resultado vuelve como una rama y, si se pierde la conexión con uno, las tareas de los demás continúan |
| [Comprobaciones de plugins](https://astera.run/guide.html#completion-plugins) | Un plugin comprueba los cambios de una tarea según tus propias reglas e informa de lo que encuentra |

<div align="center">
<img src="assets/jobs-demo.gif" width="820" alt="Grabación de pantalla: un trabajo avanzando por su grafo de dependencias; un trabajador alcanza su límite y se reanuda solo, ambas dependencias informan, y la última tarea pasa una validación y una revisión cruzada entre proveedores" />
<p><a href="https://github.com/parsingk/Astera/blob/main/assets/astera-killer-demo.mp4">▶ Grabación completa (30s)</a></p>
</div>

### Mientras no estás

| | |
|---|---|
| [Ejecución programada](https://astera.run/guide.html#scheduling) | Ejecuta una sesión según un horario: un intervalo, o una regla diaria, semanal o mensual ([▶ grabación](https://github.com/parsingk/Astera/blob/main/assets/astera-demo-schedule.mp4)) |
| [Slack](https://astera.run/guide.html#slack) | Un aviso cuando termina un turno, se alcanza un límite o hace falta tu respuesta, y tus respuestas vuelven a la sesión |
| [Host](https://astera.run/guide.html#host) | Un proceso en segundo plano se encarga de las sesiones y los Jobs, así que siguen funcionando cuando cierras la ventana |
| [CLI](https://astera.run/guide.html#headless-cli), [MCP](https://astera.run/guide.html#mcp), [SDK](https://astera.run/guide.html#sdk) | El comando `astera`, MCP y un SDK de TypeScript manejan los mismos Jobs desde una terminal, un CI, un agente o tu propio código |
| [Runtime remoto](https://astera.run/guide.html#remote-runtime) | Abre un proyecto que está en otro ordenador, por SSH o a través de tu propia LAN, VPN o Tailscale: sus archivos, Git, terminales, ejecuciones, vistas previas, sesiones y Jobs funcionan allí, sin ninguna nube de Astera de por medio |

### Espacio de trabajo

| | |
|---|---|
| [Editor y archivos](https://astera.run/guide.html#workspace) | Un editor, un árbol de archivos con el estado de git, vista previa de markdown, historial local para archivos borrados, configuraciones de ejecución leídas de tus archivos de compilación, worktrees y pull requests, y Design Mode para señalarle al agente partes de tu página web |
| [Git](https://astera.run/guide.html#git) | Tu repositorio junto a los agentes que trabajan en él: el grafo de commits, preparar cambios por archivo, hunk o línea, ramas y etiquetas, merge y rebase, stashes, blame y Git-flow. El panel sigue las ediciones y los commits de un agente a medida que ocurren |
| [Búsqueda, problemas y pruebas](https://astera.run/guide.html#workspace-search) | Una paleta de comandos, Ir a un archivo y Buscar en los archivos, abiertos desde el cuadro de búsqueda de la barra de título; los problemas de comprobaciones, revisiones y servidores de lenguaje, y los resultados de las pruebas, en el panel inferior ([Novedades](https://astera.run/guide.html#development-preview)) |
| [Navegador del agente](https://astera.run/guide.html#optional) y [espacio de trabajo de apps del agente](https://astera.run/guide.html#agent-app) | El agente abre las páginas de tu servidor de desarrollo, o ejecuta tu aplicación de escritorio fuera de tu vista, y las comprueba él mismo |
| [Kubernetes](https://astera.run/guide.html#kubernetes) | El clúster en vivo junto a tus manifiestos, registros de pods, una shell en un contenedor y redirección de puertos |
| [Plugins](https://astera.run/guide.html#plugins) | Conecta Astera con tus herramientas mediante notificaciones, eventos, fuentes de Jobs y comprobaciones de finalización, y añade agentes, paneles, pestañas, vistas de la barra lateral, elementos de la barra de estado y temas |
| [Creative Hub](https://astera.run/guide.html#creative-hub) | Cuentas para las plataformas creativas que usan tus agentes, empezando por Higgsfield, separadas de tus cuentas de Claude Code y de Codex |
| [Security & Access](https://astera.run/guide.html#security-access) | Un registro de lo que hicieron las llamadas a herramientas de los agentes, un [Sandbox](https://astera.run/guide.html#sandbox) que mantiene el trabajo de una sesión dentro de su carpeta, y [Findings](https://astera.run/guide.html#findings) sobre lo que necesita tu atención. El registro y el Sandbox están desactivados por defecto |
| [Preferencias](https://astera.run/guide.html#preferences) | Siete temas, una interfaz en coreano, inglés, japonés y español, atajos que puedes reasignar y actualizaciones desde GitHub Releases |

### How It Works

Entiende un cambio terminado sin leer todos los archivos: qué hace, qué notarán los usuarios, su flujo y los archivos
detrás de cada paso. Empieza el trabajo con `/astera-task`. Desactivado por defecto
([How It Works](https://astera.run/guide.html#how-it-works)).

<div align="center">
<img src="assets/how-it-works-demo.gif" width="820" alt="Recorrido por How It Works: sigue una tarea en curso, lee su explicación terminada y su diagrama de flujo, y selecciona un paso para ver su razonamiento y los archivos que lo implementan" />
</div>

## Documentación

- [Guía en astera.run](https://astera.run/guide.html): cada función, paso a paso (en inglés)

Los documentos siguientes están en inglés.

**Usar Astera**
- [Guía de uso diario](docs/usage-guide.md): sesiones, cuentas, los otros agentes y qué admite cada uno, programación,
  archivos, vistas previas, recuperación y ajustes
- [How It Works](docs/how-it-works.md): registrar una tarea, leer su explicación, seguir la implementación
- [Ciclo de vida de un Job](docs/jobs.md): tareas, worktrees, finalización, fusión y ejecuciones programadas
- [Runtime remoto](docs/remote-runtime.md): proyectos, sesiones y Jobs en otro ordenador
- [Configuración del bot de Slack](docs/slack-bot-setup.md): crear la app, tokens y permisos

**Automatizarlo**
- [El comando `astera`](docs/cli.md): manejar Jobs desde una shell o un CI
- [MCP](docs/mcp.md): dejar que un cliente MCP cree, ejecute y supervise Jobs
- [El SDK](docs/sdk.md): el cliente de TypeScript para construir sobre el Host

**Ampliarlo**
- [Plugins](docs/plugins.md) y el [registro de plugins](docs/plugin-registry.md): escribir, instalar y publicar plugins

**El proyecto**
- [Publicación de versiones](docs/releasing.md) y la [política de firma de código](docs/code-signing.md)

## Compilar desde el código fuente

Necesitas Node.js 22.12+ y un conjunto de herramientas de C++ para `node-pty`;
[CONTRIBUTING](.github/CONTRIBUTING.md#getting-started) (en inglés) lo indica para cada plataforma.

```bash
npm ci
npm run dev    # ejecutar en desarrollo
npm test       # Vitest
npm run dist   # empaquetar para esta plataforma en dist-installer/
```

## Contribuir

Los issues y los pull requests son bienvenidos. [CONTRIBUTING](.github/CONTRIBUTING.md) explica la configuración inicial,
dónde se encuentra cada cosa, por dónde empezar y las reglas que conviene conocer. Ejecuta `npm run typecheck`,
`npm test` y `npm run build` antes de abrir un pull request, como hace el CI. Informa de errores con el formulario en
[Issues](https://github.com/parsingk/Astera/issues/new/choose), y de problemas de seguridad de forma privada según
indica [SECURITY.md](.github/SECURITY.md).

## Patrocinar

Astera es gratuito y de código abierto. Si te resulta útil, puedes apoyar su mantenimiento y las nuevas funciones a
través de [GitHub Sponsors](https://github.com/sponsors/parsingk).

## Agradecimientos

- El modelo de orquestación entre proveedores (una coordinadora que reparte tareas a sesiones trabajadoras a través de
  una CLI local, con preguntas bloqueantes y comprobaciones de propiedad) toma sus ideas de la orquestación de agentes de
  [Orca](https://github.com/stablyai/orca). La implementación aquí es propia.
- La cadena de firma de código para Windows sigue el flujo fail-open de SignPath que Orca usa para sus versiones.
  Consulta [docs/releasing.md](docs/releasing.md).

## Licencia

[Apache License 2.0](LICENSE).
