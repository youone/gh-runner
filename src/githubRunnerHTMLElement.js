class GitHubRunner extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: 'open' });
        this.status = 'idle';
        this.name = '';
        this.owner = '';
        this.repo = '';
    }

    static get observedAttributes() {
        return ['status', 'runner-name', 'owner', 'repo'];
    }

    attributeChangedCallback(name, oldValue, newValue) {
        if (oldValue !== newValue) {
            switch (name) {
                case 'status':
                    this.status = newValue;
                    break;
                case 'runner-name':
                    this.name = newValue;
                    break;
                case 'owner':
                    this.owner = newValue;
                    break;
                case 'repo':
                    this.repo = newValue;
                    break;
            }
            this.render();
        }
    }

    connectedCallback() {
        this.render();
    }

    getStatusColor() {
        switch (this.status) {
            case 'running':
                return '#28a745';
            case 'success':
                return '#28a745';
            case 'failure':
                return '#dc3545';
            case 'queued':
                return '#ffc107';
            default:
                return '#6c757d';
        }
    }

    render() {
        this.shadowRoot.innerHTML = `
            <style>
                :host {
                    display: block;
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                }
                
                .runner-card {
                    border: 1px solid #e1e4e8;
                    border-radius: 6px;
                    padding: 16px;
                    margin: 8px 0;
                    background: white;
                    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
                }
                
                .runner-header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    margin-bottom: 8px;
                }
                
                .runner-name {
                    font-weight: 600;
                    font-size: 16px;
                    color: #24292e;
                }
                
                .status-badge {
                    padding: 4px 8px;
                    border-radius: 12px;
                    font-size: 12px;
                    font-weight: 500;
                    color: white;
                    background-color: ${this.getStatusColor()};
                    text-transform: uppercase;
                }
                
                .job-info {
                    color: #586069;
                    font-size: 14px;
                    margin-top: 4px;
                }
                
                .status-indicator {
                    width: 8px;
                    height: 8px;
                    border-radius: 50%;
                    background-color: ${this.getStatusColor()};
                    margin-right: 8px;
                }
                
                .runner-details {
                    display: flex;
                    align-items: center;
                }
            </style>
            
            <div class="runner-card">
                <div class="runner-header">
                    <div class="runner-details">
                        <div class="status-indicator"></div>
                        <span class="runner-name">${this.name || 'Unknown Runner'}</span>
                    </div>
                    <span class="status-badge">${this.status}</span>
                </div>
            </div>
        `;
    }
}

customElements.define('github-runner', GitHubRunner);