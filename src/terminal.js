class TerminalDialog {
    constructor() {
        this.dialog = null;
        this.terminal = null;
        this.ws = null;
        this.currentInstanceName = null;
    }

    open(instanceName) {
        this.currentInstanceName = instanceName;
        this.createDialog();
        this.initTerminal();
        this.connectWebSocket();
    }

    createDialog() {
        // Remove existing dialog if any
        if (this.dialog) {
            this.close();
        }

        // Create dialog overlay
        const overlay = document.createElement('div');
        overlay.id = 'terminal-overlay';
        overlay.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0, 0, 0, 0.5);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 9999;
        `;

        // Create dialog container
        const dialog = document.createElement('div');
        dialog.id = 'terminal-dialog';
        dialog.style.cssText = `
            background: #000;
            border-radius: 8px;
            box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
            width: 80%;
            height: 70%;
            max-width: 1200px;
            max-height: 800px;
            display: flex;
            flex-direction: column;
            overflow: hidden;
            position: relative;
        `;

        // Create terminal container
        const terminalContainer = document.createElement('div');
        terminalContainer.id = 'terminal-container';
        terminalContainer.style.cssText = `
            flex: 1;
            padding: 10px;
            overflow: hidden;
        `;

        dialog.appendChild(terminalContainer);
        overlay.appendChild(dialog);
        document.body.appendChild(overlay);

        this.dialog = overlay;

        // Close on overlay click
        overlay.onclick = (e) => {
            if (e.target === overlay) {
                this.close();
            }
        };

        // Close on ESC key
        const escHandler = (e) => {
            if (e.key === 'Escape') {
                this.close();
                document.removeEventListener('keydown', escHandler);
            }
        };
        document.addEventListener('keydown', escHandler);
    }

    initTerminal() {
        if (!window.Terminal) {
            console.error('xterm.js not loaded!');
            alert('Terminal library not loaded. Please refresh the page.');
            this.close();
            return;
        }

        // Create terminal instance
        this.terminal = new Terminal({
            cursorBlink: true,
            fontSize: 14,
            fontFamily: 'Consolas, "Courier New", monospace',
            theme: {
                background: '#000000',
                foreground: '#ffffff',
                cursor: '#ffffff',
                cursorAccent: '#000000',
                selection: 'rgba(255, 255, 255, 0.3)',
            },
            cols: 120,
            rows: 30
        });

        const container = document.getElementById('terminal-container');
        this.terminal.open(container);

        // Fit addon if available
        if (window.FitAddon) {
            const fitAddon = new FitAddon.FitAddon();
            this.terminal.loadAddon(fitAddon);
            fitAddon.fit();

            // Resize handler
            window.addEventListener('resize', () => {
                fitAddon.fit();
            });
        }

        // Handle terminal input
        this.terminal.onData(data => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.send(JSON.stringify({ type: 'input', data }));
            }
        });

        this.terminal.writeln('Connecting to container...');
    }

    connectWebSocket() {
        const sanitizedName = this.currentInstanceName.replace(/\//g, '-');
        // Use current host and protocol for proxy support
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        
        // Build WebSocket URL using the same BASE_URL as the rest of the app
        let wsUrl;
        if (window.APP_BASE_URL) {
            // Convert http(s):// to ws(s):// and use BASE_URL path
            const baseWsUrl = window.APP_BASE_URL.replace(/^https?/, protocol.slice(0, -1));
            // Remove trailing slash if present
            const basePath = baseWsUrl.endsWith('/') ? baseWsUrl.slice(0, -1) : baseWsUrl;
            wsUrl = `${basePath}/github/runner/${sanitizedName}/terminal`;
        } else {
            // Fallback: use current location
            const host = window.location.host;
            wsUrl = `${protocol}//${host}/github/runner/${sanitizedName}/terminal`;
        }

        this.terminal.writeln(`Connecting to ${wsUrl}...`);

        try {
            this.ws = new WebSocket(wsUrl);

            this.ws.onopen = () => {
                this.terminal.clear();
                this.terminal.writeln('Connected! Starting shell session...\r\n');
            };

            this.ws.onmessage = (event) => {
                try {
                    const message = JSON.parse(event.data);
                    if (message.type === 'output' || message.type === 'data') {
                        this.terminal.write(message.data || message.message);
                    } else if (message.type === 'error') {
                        this.terminal.writeln(`\r\n\x1b[31mError: ${message.message}\x1b[0m`);
                    }
                } catch (e) {
                    // Raw data, write directly
                    this.terminal.write(event.data);
                }
            };

            this.ws.onerror = (error) => {
                console.error('WebSocket error:', error);
                this.terminal.writeln('\r\n\x1b[31mWebSocket connection error\x1b[0m');
            };

            this.ws.onclose = () => {
                this.terminal.writeln('\r\n\x1b[33mConnection closed\x1b[0m');
            };

        } catch (error) {
            console.error('Failed to connect:', error);
            this.terminal.writeln(`\r\n\x1b[31mFailed to connect: ${error.message}\x1b[0m`);
        }
    }

    close() {
        // Close WebSocket
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }

        // Dispose terminal
        if (this.terminal) {
            this.terminal.dispose();
            this.terminal = null;
        }

        // Remove dialog
        if (this.dialog) {
            this.dialog.remove();
            this.dialog = null;
        }

        this.currentInstanceName = null;
    }
}

// Global instance
window.terminalDialog = new TerminalDialog();
