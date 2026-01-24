class GitHubRunner {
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
}
