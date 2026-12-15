const { joinVoiceChannel, createAudioPlayer, createAudioResource, AudioPlayerStatus, VoiceConnectionStatus, entersState } = require('@discordjs/voice');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

class Queue extends Array {
    constructor() {
        super();
        this.current = null;
        this.previous = [];
    }
    get size() { return this.length; }
    add(track) { this.push(track); }
    clear() { this.length = 0; }
    shuffle() {
        for (let i = this.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [this[i], this[j]] = [this[j], this[i]];
        }
    }
}

class Player extends EventEmitter {
    constructor(manager, { guildId, textId, voiceId, volume = 80, deaf = true }) {
        super();
        this.manager = manager;
        this.guildId = guildId;
        this.textId = textId;
        this.voiceId = voiceId;
        this.queue = new Queue();
        this.data = new Map();
        this.volume = volume;
        this.loop = 'none';
        this.playing = false;
        this.paused = false;
        this._seekOffset = 0;
        this._deaf = deaf;
        this._destroyed = false;

        this.audioPlayer = createAudioPlayer();
        this.connection = null;
        this._setupListeners();
    }

    async connect() {
        const guild = this.manager.client.guilds.cache.get(this.guildId);
        if (!guild) throw new Error('Serveur introuvable.');

        this.connection = joinVoiceChannel({
            channelId: this.voiceId,
            guildId: this.guildId,
            adapterCreator: guild.voiceAdapterCreator,
            selfDeaf: this._deaf,
        });
        this.connection.subscribe(this.audioPlayer);

        this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
            try {
                await Promise.race([
                    entersState(this.connection, VoiceConnectionStatus.Signalling, 5000),
                    entersState(this.connection, VoiceConnectionStatus.Connecting, 5000),
                ]);
            } catch {
                this.destroy();
            }
        });
    }

    _setupListeners() {
        this.audioPlayer.on(AudioPlayerStatus.Idle, () => {
            if (this._destroyed) return;

            if (this.loop === 'track' && this.queue.current) {
                this._playResource(this.queue.current);
                return;
            }

            if (this.queue.current) {
                this.queue.previous.unshift(this.queue.current);
                if (this.queue.previous.length > 30) this.queue.previous.pop();
                if (this.loop === 'queue') this.queue.push(this.queue.current);
            }

            if (this.queue.length > 0) {
                this.queue.current = this.queue.shift();
                this._playResource(this.queue.current);
            } else {
                this.queue.current = null;
                this.playing = false;
                this.manager.emit('playerEmpty', this);
            }
        });

        this.audioPlayer.on('error', (err) => {
            console.error(`[Player] Erreur [${this.guildId}]:`, err.message?.substring(0, 200));
            this.manager.emit('playerError', this, err);
            if (this.queue.current) {
                this.queue.previous.unshift(this.queue.current);
            }
            if (this.queue.length > 0) {
                this.queue.current = this.queue.shift();
                this._playResource(this.queue.current);
            } else {
                this.queue.current = null;
                this.playing = false;
            }
        });
    }

    _playResource(track, seekMs = 0) {
        if (!track?.filePath) return;

        let input;
        if (seekMs > 0) {
            const ff = spawn('ffmpeg', [
                '-ss', String(seekMs / 1000),
                '-i', track.filePath,
                '-f', 'ogg', '-c:a', 'libopus',
                '-ar', '48000', '-ac', '2',
                'pipe:1',
            ], { stdio: ['ignore', 'pipe', 'ignore'] });
            ff.on('error', () => {});
            input = ff.stdout;
        } else {
            input = track.filePath;
        }

        const resource = createAudioResource(input, { inlineVolume: true });
        resource.volume?.setVolume(this.volume / 100);
        this._seekOffset = seekMs;
        this.audioPlayer.play(resource);
        this.playing = true;
        this.paused = false;

        this.manager.emit('playerStart', this, track);

        const loopCount = this.data.get('loopCount');
        if (loopCount && this.loop === 'track') {
            const n = (this.data.get('currentLoopCount') || 0) + 1;
            if (n >= loopCount) {
                this.loop = 'none';
                this.data.delete('loopCount');
                this.data.delete('currentLoopCount');
            } else {
                this.data.set('currentLoopCount', n);
            }
        }
    }

    get position() {
        const resource = this.audioPlayer.state?.resource;
        return this._seekOffset + (resource?.playbackDuration || 0);
    }

    play(track, options = {}) {
        if (track) {
            if (this.queue.current && !options.replaceCurrent) {
                this.queue.previous.unshift(this.queue.current);
                if (this.queue.previous.length > 30) this.queue.previous.pop();
            }
            this.queue.current = track;
            this._playResource(track);
            return;
        }
        if (this.queue.current) {
            this._playResource(this.queue.current);
            return;
        }
        if (this.queue.length > 0) {
            this.queue.current = this.queue.shift();
            this._playResource(this.queue.current);
        }
    }

    skip() { this.audioPlayer.stop(); }

    pause(paused) {
        if (paused) { this.audioPlayer.pause(); this.paused = true; }
        else { this.audioPlayer.unpause(); this.paused = false; }
    }

    setLoop(mode) { this.loop = mode; }

    setVolume(vol) {
        this.volume = vol;
        const resource = this.audioPlayer.state?.resource;
        if (resource?.volume) resource.volume.setVolume(vol / 100);
    }

    setVoiceChannel(channelId) {
        this.voiceId = channelId;
        const guild = this.manager.client.guilds.cache.get(this.guildId);
        if (guild) {
            this.connection = joinVoiceChannel({
                channelId,
                guildId: this.guildId,
                adapterCreator: guild.voiceAdapterCreator,
                selfDeaf: this._deaf,
            });
            this.connection.subscribe(this.audioPlayer);
        }
    }

    seek(positionMs) {
        if (!this.queue.current?.filePath) throw new Error('Rien en lecture.');
        this._playResource(this.queue.current, Math.max(0, Math.round(positionMs)));
    }

    destroy() {
        this._destroyed = true;
        this.queue.clear();
        this.queue.current = null;
        this.playing = false;
        this.paused = false;
        this.audioPlayer.stop(true);
        try { this.connection?.destroy(); } catch {}
        this.manager.players.delete(this.guildId);
    }
}

class PlayerManager extends EventEmitter {
    constructor(client) {
        super();
        this.client = client;
        this.players = new Map();
    }

    async createPlayer(opts) {
        if (this.players.has(opts.guildId)) return this.players.get(opts.guildId);
        const player = new Player(this, opts);
        await player.connect();
        this.players.set(opts.guildId, player);
        return player;
    }
}

module.exports = { PlayerManager };
