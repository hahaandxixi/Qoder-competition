import Phaser from 'phaser';
import { CARD, COMBAT, GAME_HEIGHT, GAME_WIDTH, MEME, PLAYER, QUIZ, UI } from '../config/balance';
import { COLORS, CSS, FONTS, TEX } from '../config/theme';
import { CARDS, STRINGS, shuffle } from '../data';
import type { CardDef, ResultPayload, RunState } from '../types/game';
import {
  addHotTag,
  addScanlines,
  damagePopup,
  glitchText,
  makeTape,
  paperPanel,
  pixelBurst,
  stamp,
} from '../art/uiKit';
import { Player, type PlayerCallbacks } from '../entities/Player';
import { SchoolEnemy, type SchoolEnemyHost } from '../entities/SchoolEnemy';
import { Ally } from '../entities/Ally';
import { Hud } from '../ui/Hud';
import { QuizOverlay } from '../ui/QuizOverlay';
import { TouchControls, isTouchDevice } from '../ui/TouchControls';
import { CardSystem, type CardHost } from '../systems/CardSystem';
import { MemeMeter } from '../systems/MemeMeter';
import { QuizSystem } from '../systems/QuizSystem';
import { elapsedMs, getRunState } from '../systems/RunState';
import { audio } from '../systems/AudioSystem';
import { voice, type VoicePresenter } from '../systems/VoiceSystem';
import { createVoicePresenter } from '../ui/VoiceSubtitle';

const SCHOOL_WIDTH = 4300;
const GROUND_Y = 636;
const DOOR1_X = 1840;
const DOOR2_X = 3400;
const EXIT_X = 4110;
const CHECKPOINT_X = 1990;
const TOILET_X = 2430;

const GROUND_SEGMENTS: Array<[number, number]> = [
  [0, 1500],
  [1640, 900],
  [2660, 900],
  [3680, 620],
];

const PLATFORMS: Array<[number, number, number, number]> = [
  [260, 542, 180, 24],
  [620, 470, 160, 24],
  [980, 540, 180, 24],
  [1320, 470, 150, 24],
  [1720, 530, 160, 24],
  [2100, 470, 180, 24],
  [2340, 540, 160, 24],
  [2740, 520, 180, 24],
  [3020, 450, 170, 24],
  [3260, 530, 150, 24],
  [3740, 520, 180, 24],
  [3980, 450, 160, 24],
];

interface RunFormation {
  x: number;
  minX: number;
  maxX: number;
  dir: 1 | -1;
  speed: number;
  visual: Phaser.GameObjects.Container;
  lastHitAt: number;
}

export class SchoolScene extends Phaser.Scene {
  private run!: RunState;
  private player!: Player;
  private hud!: Hud;
  private touch: TouchControls | null = null;
  private meme!: MemeMeter;
  private cards!: CardSystem;
  private readonly quizSystem = new QuizSystem();
  private quizOverlay: QuizOverlay | null = null;
  private readonly solids: Phaser.GameObjects.Rectangle[] = [];
  private readonly enemies: SchoolEnemy[] = [];
  private enemyGroup!: Phaser.Physics.Arcade.Group;
  private bullets!: Phaser.Physics.Arcade.Group;
  private enemyBullets!: Phaser.Physics.Arcade.Group;
  private ally: Ally | null = null;
  private midLayer!: Phaser.GameObjects.TileSprite;
  private gate1Visual: Phaser.GameObjects.Container | null = null;
  private gate2Visual: Phaser.GameObjects.Container | null = null;
  private toiletFooter: Phaser.GameObjects.Text | null = null;
  private gate1Block: Phaser.GameObjects.Rectangle | null = null;
  private gate2Block: Phaser.GameObjects.Rectangle | null = null;
  private exitBlock: Phaser.GameObjects.Rectangle | null = null;
  private gate1Collider: Phaser.Physics.Arcade.Collider | null = null;
  private gate2Collider: Phaser.Physics.Arcade.Collider | null = null;
  private exitCollider: Phaser.Physics.Arcade.Collider | null = null;
  private rewardRoot: Phaser.GameObjects.Container | null = null;
  private rewardCleanups: Array<() => void> = [];
  private rewardOpen = false;
  private selectingReward = false;
  private quizOpen = false;
  private gateAnimating = false;
  private gate1Passed = false;
  private gate2Passed = false;
  private toiletUsed = false;
  private nearGate1 = false;
  private nearGate2 = false;
  private nearToilet = false;
  private nearExit = false;
  private respawning = false;
  private finished = false;
  private transitioning = false;
  private spawnPoint = { x: 150, y: 560 };
  private pendingReason = '早八点名未通过';
  private lastRunDust = 0;
  private cardsChangedHandler: (() => void) | null = null;
  private eKey: Phaser.Input.Keyboard.Key | null = null;
  private voicePresenter: VoicePresenter | null = null;
  private readonly formations: RunFormation[] = [];

  constructor() {
    super('School');
  }

  create(): void {
    this.quizOpen = false;
    this.rewardOpen = false;
    this.selectingReward = false;
    this.respawning = false;
    this.finished = false;
    this.transitioning = false;
    this.gateAnimating = false;
    this.ally = null;
    this.quizOverlay = null;
    this.gate1Visual = null;
    this.gate2Visual = null;
    this.toiletFooter = null;
    this.gate1Block = null;
    this.gate2Block = null;
    this.exitBlock = null;
    this.gate1Collider = null;
    this.gate2Collider = null;
    this.exitCollider = null;
    this.rewardRoot = null;
    this.rewardCleanups = [];
    this.solids.length = 0;
    this.enemies.length = 0;
    this.formations.length = 0;
    this.cardsChangedHandler = null;
    this.lastRunDust = 0;
    this.voicePresenter = null;

    this.run = getRunState(this);
    this.run.act = 3;
    if (this.run.hp <= 0) {
      this.run.hp = PLAYER.maxHp;
    }
    this.gate1Passed = this.run.act3Door1Passed === true;
    this.gate2Passed = this.run.act3Door2Passed === true;
    this.toiletUsed = this.run.act3ToiletUsed === true;
    this.spawnPoint = this.gate2Passed
      ? { x: 3990, y: 560 }
      : this.gate1Passed
        ? { x: CHECKPOINT_X, y: 560 }
        : { x: 150, y: 560 };

    this.physics.world.setBounds(0, 0, SCHOOL_WIDTH, 1000);
    this.cameras.main.setBounds(0, 0, SCHOOL_WIDTH, GAME_HEIGHT);
    this.cameras.main.fadeIn(260, 23, 19, 16);
    audio.resetSceneMix();
    audio.setMusic('level');
    voice.stopAll();
    voice.resetOneShots();
    voice.preloadAll();
    this.voicePresenter = createVoicePresenter(this);
    voice.setPresenter(this.voicePresenter);

    this.buildBackground();
    this.buildGeometry();
    this.player = new Player(this, this.spawnPoint.x, this.spawnPoint.y, this.run.hp, this.makePlayerCallbacks());
    this.player.applyProgression(this.run.meleeOwned === true, this.run.weapon);
    this.meme = new MemeMeter(this.run);
    this.initGroups();
    this.spawnEnemies();
    this.setupCollisions();
    this.buildGateBlocks();
    this.setupHud();
    this.setupTouch();
    this.touch?.setWeaponButtonVisible(this.player.hasMelee());
    this.setupCamera();
    this.eKey = this.input.keyboard?.addKey(Phaser.Input.Keyboard.KeyCodes.E) ?? null;

    this.showIntro();
    addScanlines(this, 90);
    this.events.once('shutdown', () => this.cleanupScene());
  }

  override update(time: number, delta: number): void {
    if (!this.player) {
      return;
    }
    this.midLayer.tilePositionX = this.cameras.main.scrollX * 0.24;
    if (this.finished) {
      return;
    }
    this.player.tick(time, delta);
    this.quizOverlay?.update(delta);
    if (!this.quizOpen && !this.rewardOpen) {
      this.enemies.forEach((enemy) => enemy.tick(time));
      this.updateFormations(time, delta);
    }
    this.tickAlly(time);
    this.cleanupProjectiles(time);
    this.updateRunDust(time);
    this.updateInteractions();

    if (!this.respawning && !this.transitioning && this.player.y > 840) {
      this.handleFall();
    }

    this.hud.updatePlayer(this.player.getHp(), this.player.getMaxHp());
    this.hud.updateWeapon(this.player.getWeaponMode(), this.player.hasMelee());
    audio.setTension(this.player.getHp() <= this.player.getMaxHp() * PLAYER.lowHpRatio);
    this.hud.updateMeme(this.meme.getValue(), this.meme.isBurstActive(), this.meme.getStreak());
    this.cards.update(delta);
    this.hud.updateActiveEffects(this.cards.getActiveEffects());
    this.meme.update(delta);
    this.run.hp = this.player.getHp();
    this.meme.sync(this.run);
    this.run.cards = [...this.run.cards];
  }

  private makePlayerCallbacks(): PlayerCallbacks {
    return {
      fireShot: (x, y, facing) => this.firePlayerShot(x, y, facing),
      meleeHit: (x, y, facing, damage) => this.performMeleeHit(x, y, facing, damage),
      dashTrail: (x, y) => this.spawnDashDust(x, y),
      jumped: (doubleJump) => this.spawnJumpDust(doubleJump),
      damaged: (amount, hp) => {
        this.run.hp = hp;
        this.cameras.main.shake(110, COMBAT.cameraShakeLight);
        this.cameras.main.flash(70, 120, 30, 22, false);
        damagePopup(this, this.player.x, this.player.y - 62, `-${amount}`, COLORS.rust, 30);
      },
      died: () => this.handleDeath(),
      shieldBroke: () => {
        this.hud.toast(STRINGS.toasts.shieldBreak, 'neon');
        pixelBurst(this, this.player.x, this.player.y, COLORS.neon, 10, 1.2);
        this.cameras.main.flash(90, 75, 227, 200, false);
      },
      weaponChanged: (mode) => {
        this.run.weapon = mode;
        this.hud.updateWeapon(mode, this.player.hasMelee());
        this.touch?.setWeaponButtonVisible(this.player.hasMelee());
      },
    };
  }

  private performMeleeHit(x: number, y: number, facing: 1 | -1, damage: number): void {
    if (this.finished) {
      return;
    }
    const total = Math.round(damage * this.meme.getDamageMultiplier());
    let hit = false;
    this.enemies.forEach((enemy) => {
      if (!enemy.active || !enemy.isAlive()) {
        return;
      }
      const dx = enemy.x - x;
      const inFront = facing > 0 ? dx >= -30 : dx <= 30;
      if (!inFront || Math.abs(dx) > 116 || Math.abs(enemy.y - y) > 96) {
        return;
      }
      enemy.takeHit(total, this.player.x);
      hit = true;
      pixelBurst(this, enemy.x, enemy.y - 8, COLORS.warning, 6, 0.8);
    });
    [...this.enemyBullets.getChildren()].forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (!bullet.active) {
        return;
      }
      if (Math.abs(bullet.x - x) <= 118 && Math.abs(bullet.y - y) <= 118) {
        pixelBurst(this, bullet.x, bullet.y, COLORS.paperDim, 3, 0.6);
        bullet.destroy();
        hit = true;
      }
    });
    if (hit) {
      this.cameras.main.shake(70, COMBAT.cameraShakeLight);
    }
  }

  private buildBackground(): void {
    const sky = this.add.graphics();
    sky.fillStyle(0xb9c6b4, 1);
    sky.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    sky.fillStyle(0xd8d3b9, 1);
    sky.fillRect(0, 0, GAME_WIDTH, 370);
    sky.fillStyle(0xe8dfc8, 0.85);
    sky.fillRect(0, 280, GAME_WIDTH, 90);
    sky.fillStyle(0xa83a22, 0.85);
    sky.fillCircle(1080, 150, 78);
    sky.fillStyle(0x171310, 0.9);
    for (let i = 0; i < 7; i += 1) {
      sky.fillRect(1000, 74 + i * 22, 170, 4 + (i % 3) * 3);
    }

    const building = this.add.graphics();
    building.fillStyle(COLORS.coal, 0.82);
    building.fillRect(30, 330, 350, 190);
    building.fillRect(430, 300, 300, 220);
    building.fillRect(790, 350, 260, 170);
    building.fillRect(1090, 320, 190, 200);
    building.fillStyle(COLORS.paperDark, 0.55);
    for (let bx = 50; bx < 390; bx += 54) {
      for (let by = 356; by < 500; by += 40) {
        building.fillRect(bx, by, 28, 20);
      }
    }
    for (let bx = 456; bx < 710; bx += 56) {
      for (let by = 326; by < 500; by += 40) {
        building.fillRect(bx, by, 30, 20);
      }
    }
    building.fillStyle(COLORS.rust, 0.9);
    building.fillRect(430, 300, 300, 12);
    building.fillRect(30, 330, 350, 10);

    const track = this.add.graphics();
    track.fillStyle(0x8c5a44, 0.7);
    track.fillRect(0, 520, GAME_WIDTH, 116);
    track.fillStyle(0x9e6a4e, 0.7);
    track.fillRect(0, 540, GAME_WIDTH, 3);
    track.fillRect(0, 590, GAME_WIDTH, 3);
    track.fillStyle(COLORS.paper, 0.25);
    for (let x = 0; x < GAME_WIDTH; x += 96) {
      track.fillRect(x, 566, 52, 2);
    }

    this.midLayer = this.add.tileSprite(0, 280, GAME_WIDTH, 340, TEX.islandMid);
    this.midLayer.setOrigin(0);
    this.midLayer.setScrollFactor(0);
    this.midLayer.setAlpha(0.12);
    this.midLayer.setDepth(-8);

    const cover = this.add.graphics();
    cover.fillStyle(COLORS.coal, 0.18);
    cover.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    cover.setDepth(-6);

    const banner = addHotTag(this, 150, 180, 'MJ 校园 · 早八点名', COLORS.warning, -0.03);
    banner.setScrollFactor(0);
    banner.setDepth(95);
    const banner2 = addHotTag(this, 1120, 214, '#值周主任在看着你#', COLORS.rust, 0.025);
    banner2.setScrollFactor(0);
    banner2.setDepth(95);
  }

  private buildGeometry(): void {
    GROUND_SEGMENTS.forEach(([x, width], index) => this.drawGround(x, width, index));
    PLATFORMS.forEach(([x, y, w, h], index) => this.drawPlatform(x, y, w, h, index));
    this.drawFormationHazards();
    this.drawGate(DOOR1_X, STRINGS.act3.gate1Name, 'ROSTER // 点名册', COLORS.warning);
    this.drawGate(DOOR2_X, STRINGS.act3.gate2Name, 'BROADCAST // 广播室', COLORS.neon);
    this.drawToilet();
    this.drawExit();
    this.drawSigns();
  }

  private drawGround(x: number, width: number, index: number): void {
    const height = 84;
    this.addSolid(x + width / 2, GROUND_Y + height / 2, width, height);
    const g = this.add.graphics();
    g.setDepth(10);
    g.fillStyle(0x5c5343, 1);
    g.fillRect(x, GROUND_Y, width, height);
    g.fillStyle(0x8c7a5e, 1);
    g.fillRect(x, GROUND_Y, width, 20);
    g.fillStyle(COLORS.paperDark, 0.8);
    g.fillRect(x, GROUND_Y, width, 4);
    g.fillStyle(COLORS.rust, 0.65);
    g.fillRect(x, GROUND_Y + 4, width, 3);
    g.lineStyle(1, COLORS.coal, 0.32);
    for (let sx = x + 54; sx < x + width; sx += 108) {
      g.lineBetween(sx, GROUND_Y + 20, sx, GROUND_Y + height);
    }
    g.fillStyle(COLORS.coal, 0.22);
    for (let sx = x + 20; sx < x + width; sx += 220) {
      g.fillRect(sx, GROUND_Y + 38, 110, 3);
      g.fillRect(sx, GROUND_Y + 50, 70, 2);
    }
    g.fillStyle(COLORS.warning, 0.6);
    g.fillRect(x + 24, GROUND_Y + 9, Math.min(100, width - 48), 4);
    const label = this.add.text(x + 24, GROUND_Y + 60, `跑道 ${String(index + 1).padStart(2, '0')} // 就位`, {
      fontFamily: FONTS.mono,
      fontSize: '9px',
      color: CSS.paperDim,
    });
    label.setDepth(11);
    label.setAlpha(0.45);
  }

  private drawPlatform(x: number, y: number, w: number, h: number, index: number): void {
    this.addSolid(x + w / 2, y + h / 2, w, h);
    const g = this.add.graphics();
    g.setDepth(10);
    g.fillStyle(COLORS.coal, 0.35);
    g.fillRect(x + 5, y + h - 2, w, 7);
    g.fillStyle(0x6c563d, 1);
    g.fillRect(x, y, w, h);
    g.fillStyle(0x8f7351, 1);
    g.fillRect(x + 4, y + 4, w - 8, 4);
    g.lineStyle(2, COLORS.coal, 0.9);
    g.strokeRect(x, y, w, h);
    g.fillStyle(COLORS.warning, 0.5);
    g.fillRect(x + 8, y + 9, Math.min(42, w - 16), 3);
    if (index % 4 === 0) {
      const label = this.add.text(x + 8, y - 15, '看台 / 可落脚', {
        fontFamily: FONTS.mono,
        fontSize: '8px',
        color: CSS.coal,
      });
      label.setAlpha(0.5);
      label.setDepth(11);
    }
  }

  private drawFormationHazards(): void {
    this.createFormation(430, 760, 1, 96);
    this.createFormation(1040, 1430, -1, 118);
    this.createFormation(2760, 3120, 1, 112);
    this.createFormation(3220, 3510, -1, 98);
  }

  private createFormation(startX: number, endX: number, dir: 1 | -1, speed: number): void {
    const visual = this.add.container(startX, GROUND_Y - 46);
    visual.setDepth(17);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.2);
    g.fillEllipse(0, 44, 94, 10);
    const colors = [COLORS.rust, COLORS.warning, COLORS.paperDim, COLORS.neon];
    for (let i = 0; i < 4; i += 1) {
      const sx = -42 + i * 28;
      const tone = colors[i % colors.length] ?? COLORS.warning;
      g.fillStyle(COLORS.coal, 1);
      g.fillRect(sx - 10, -42, 24, 34);
      g.fillStyle(tone, 1);
      g.fillRect(sx - 7, -36, 18, 20);
      g.fillStyle(0xd7b48a, 1);
      g.fillRect(sx - 4, -32, 12, 10);
      g.fillStyle(COLORS.coal, 1);
      g.fillRect(sx - 5, -35, 14, 4);
      g.fillStyle(COLORS.coal, 1);
      g.fillRect(sx - 6, -8, 6, 24);
      g.fillRect(sx + 4, -8, 6, 24);
      g.fillStyle(COLORS.warning, 1);
      g.fillRect(sx - 12, -24, 3, 6);
    }
    const sign = this.add.text(0, -62, '跑操方阵 · 别停', {
      fontFamily: FONTS.mono,
      fontSize: '9px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    sign.setOrigin(0.5);
    visual.add([g, sign]);
    this.formations.push({
      x: startX,
      minX: startX,
      maxX: endX,
      dir,
      speed,
      visual,
      lastHitAt: -Infinity,
    });
  }

  private updateFormations(time: number, delta: number): void {
    const step = delta / 1000;
    this.formations.forEach((formation) => {
      formation.x += formation.dir * formation.speed * step;
      if (formation.x > formation.maxX) {
        formation.x = formation.maxX;
        formation.dir = -1;
      } else if (formation.x < formation.minX) {
        formation.x = formation.minX;
        formation.dir = 1;
      }
      formation.visual.setX(formation.x);
      const bob = Math.sin(time / 130 + formation.minX) * 2;
      formation.visual.setY(GROUND_Y - 46 + bob);
      if (
        !this.quizOpen &&
        !this.rewardOpen &&
        !this.player.isDead() &&
        Math.abs(this.player.x - formation.x) < 76 &&
        this.player.y > 556 &&
        time >= formation.lastHitAt + 900
      ) {
        formation.lastHitAt = time;
        const actual = this.player.takeDamage(12, formation.x);
        if (actual > 0) {
          this.hud.toast(STRINGS.act3.formationHint, 'rust');
          this.cameras.main.shake(110, COMBAT.cameraShakeLight);
        }
      }
    });
  }

  private drawGate(x: number, title: string, subtitle: string, accent: number): void {
    const root = this.add.container(x, 470);
    root.setDepth(15);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.9);
    g.fillRect(-84, -162, 168, 324);
    g.fillStyle(0x343b3a, 1);
    g.fillRect(-72, -152, 144, 304);
    g.lineStyle(3, COLORS.paperDark, 0.6);
    g.strokeRect(-72, -152, 144, 304);
    g.fillStyle(accent, 0.8);
    g.fillRect(-72, -152, 144, 10);
    g.fillStyle(COLORS.coalSoft, 1);
    g.fillRect(-54, -124, 108, 90);
    g.lineStyle(2, accent, 0.7);
    g.strokeRect(-54, -124, 108, 90);
    g.fillStyle(COLORS.paper, 0.92);
    g.fillRect(-46, -116, 92, 74);
    g.fillStyle(accent, 0.9);
    g.fillRect(-46, -116, 92, 12);
    g.fillStyle(COLORS.coal, 0.28);
    for (let row = 0; row < 4; row += 1) {
      g.fillRect(-36, -94 + row * 14, 72, 2);
    }
    g.fillStyle(COLORS.warning, 0.9);
    g.fillCircle(52, 110, 8);
    g.fillStyle(COLORS.coal, 1);
    g.fillCircle(52, 110, 4);
    const screenTitle = this.add.text(0, -110, title, {
      fontFamily: FONTS.display,
      fontSize: '14px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    screenTitle.setOrigin(0.5);
    const screenSub = this.add.text(0, -84, subtitle, {
      fontFamily: FONTS.mono,
      fontSize: '8px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    screenSub.setOrigin(0.5);
    const footer = this.add.text(0, 84, 'LOCKED // 按 E', {
      fontFamily: FONTS.mono,
      fontSize: '10px',
      color: CSS.paperDim,
    });
    footer.setOrigin(0.5);
    const tape = makeTape(this, 0, -168, 90, 16, COLORS.warning);
    tape.setRotation(-0.035);
    root.add([g, screenTitle, screenSub, footer, tape]);
    if (x === DOOR1_X) {
      this.gate1Visual = root;
    } else {
      this.gate2Visual = root;
    }
  }

  private drawToilet(): void {
    const root = this.add.container(TOILET_X, 566);
    root.setDepth(14);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.85);
    g.fillRect(-54, -116, 108, 186);
    g.fillStyle(0x4f6a5a, 1);
    g.fillRect(-46, -108, 92, 178);
    g.lineStyle(3, COLORS.paperDark, 0.55);
    g.strokeRect(-46, -108, 92, 178);
    g.fillStyle(COLORS.paper, 0.9);
    g.fillRect(-26, -90, 52, 40);
    g.fillStyle(COLORS.coal, 1);
    g.fillRect(-16, -82, 8, 24);
    g.fillRect(0, -82, 8, 24);
    g.fillRect(-26, -52, 52, 4);
    g.fillStyle(COLORS.warning, 0.85);
    g.fillRect(-46, -108, 92, 8);
    const title = this.add.text(0, -72, 'WC', {
      fontFamily: FONTS.display,
      fontSize: '20px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    title.setOrigin(0.5);
    const footer = this.add.text(0, 52, this.toiletUsed ? '已蹲过' : '按 E 躲避', {
      fontFamily: FONTS.mono,
      fontSize: '10px',
      color: this.toiletUsed ? CSS.rust : CSS.paper,
    });
    footer.setOrigin(0.5);
    this.toiletFooter = footer;
    const sign = addHotTag(this, TOILET_X, 392, '厕所安全屋', COLORS.neon, 0.04);
    sign.setDepth(16);
    root.add([g, title, footer]);
  }

  private drawExit(): void {
    const root = this.add.container(EXIT_X, 470);
    root.setDepth(12);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.96);
    g.fillRect(-120, -176, 240, 342);
    g.fillStyle(COLORS.rust, 0.9);
    g.fillRect(-120, -176, 240, 12);
    g.fillStyle(COLORS.coalSoft, 1);
    g.fillRect(-94, -140, 188, 306);
    g.fillStyle(COLORS.neon, 0.08);
    g.fillRect(-84, -130, 168, 292);
    g.lineStyle(3, COLORS.paperDark, 0.55);
    g.strokeRect(-94, -140, 188, 306);
    const title = this.add.text(0, -158, '操场主席台', {
      fontFamily: FONTS.display,
      fontSize: '23px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    title.setOrigin(0.5);
    const sub = this.add.text(0, -136, 'ASSEMBLY // 值周主任', {
      fontFamily: FONTS.mono,
      fontSize: '9px',
      color: CSS.warning,
    });
    sub.setOrigin(0.5);
    root.add([g, title, sub]);
    const tag = addHotTag(this, EXIT_X, 250, '广播室出口 · 主席台', COLORS.warning, 0.02);
    tag.setDepth(16);
  }

  private drawSigns(): void {
    this.addWorldSign(250, 462, 280, 110, '开学通知', [
      'A / D 移动 · SPACE 二段跳',
      'J 射击 · K 冲刺',
      '按 E 与门和厕所交互',
    ]);
    const hint = addHotTag(this, 620, 560, STRINGS.act3.formationHint, COLORS.warning, -0.02);
    hint.setDepth(16);
    hint.setScale(0.72);
    const doorHint = addHotTag(this, 1680, 566, '花名册门 →', COLORS.paperDim, -0.02);
    doorHint.setDepth(16);
    const door2Hint = addHotTag(this, 3260, 566, '广播室 →', COLORS.paperDim, 0.02);
    door2Hint.setDepth(16);
    const bossHint = addHotTag(this, 3950, 566, '主席台 →', COLORS.warning, 0.02);
    bossHint.setDepth(16);
  }

  private addWorldSign(x: number, y: number, w: number, h: number, title: string, lines: string[]): void {
    const g = this.add.graphics();
    g.setDepth(11);
    g.fillStyle(COLORS.coal, 0.92);
    g.fillRect(x - w / 2, y - h / 2, w, h);
    g.lineStyle(2, COLORS.warning, 0.65);
    g.strokeRect(x - w / 2, y - h / 2, w, h);
    g.fillStyle(COLORS.rust, 0.9);
    g.fillRect(x - w / 2, y - h / 2, 6, h);
    const titleText = this.add.text(x, y - h / 2 + 16, title, {
      fontFamily: FONTS.mono,
      fontSize: '11px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    titleText.setOrigin(0.5);
    titleText.setDepth(12);
    const body = this.add.text(x, y + 6, lines.join('\n'), {
      fontFamily: FONTS.body,
      fontSize: '11px',
      color: CSS.paper,
      align: 'center',
      lineSpacing: 5,
    });
    body.setOrigin(0.5);
    body.setDepth(12);
    body.setAlpha(0.8);
  }

  private addSolid(centerX: number, centerY: number, width: number, height: number): void {
    const rect = this.add.rectangle(centerX, centerY, width, height, 0x000000, 0);
    this.physics.add.existing(rect, true);
    this.solids.push(rect);
  }

  private buildGateBlocks(): void {
    if (this.gate1Passed) {
      this.openGateVisual(1, false);
    } else {
      this.gate1Block = this.makeGateBlock(DOOR1_X);
      this.gate1Collider = this.physics.add.collider(this.player, this.gate1Block);
    }
    if (this.gate2Passed) {
      this.openGateVisual(2, false);
    } else {
      this.gate2Block = this.makeGateBlock(DOOR2_X);
      this.gate2Collider = this.physics.add.collider(this.player, this.gate2Block);
    }
    if (!this.gate2Passed) {
      this.exitBlock = this.makeGateBlock(EXIT_X);
      this.exitCollider = this.physics.add.collider(this.player, this.exitBlock);
    }
  }

  private makeGateBlock(x: number): Phaser.GameObjects.Rectangle {
    const block = this.add.rectangle(x, 470, 96, 332, 0x000000, 0);
    this.physics.add.existing(block, true);
    return block;
  }

  private openGateVisual(gate: 1 | 2, animate: boolean): void {
    const visual = gate === 1 ? this.gate1Visual : this.gate2Visual;
    const collider = gate === 1 ? this.gate1Collider : this.gate2Collider;
    const block = gate === 1 ? this.gate1Block : this.gate2Block;
    if (collider) {
      collider.destroy();
      if (gate === 1) {
        this.gate1Collider = null;
      } else {
        this.gate2Collider = null;
      }
    }
    if (block) {
      block.destroy();
      if (gate === 1) {
        this.gate1Block = null;
      } else {
        this.gate2Block = null;
      }
    }
    visual?.setAlpha(0.35);
    if (animate) {
      const glow = this.add.graphics();
      glow.setDepth(16);
      glow.fillStyle(gate === 1 ? COLORS.warning : COLORS.neon, 0.16);
      glow.fillRect((gate === 1 ? DOOR1_X : DOOR2_X) - 84, 340, 168, 300);
      glow.lineStyle(4, gate === 1 ? COLORS.warning : COLORS.neon, 0.8);
      glow.strokeRect((gate === 1 ? DOOR1_X : DOOR2_X) - 84, 340, 168, 300);
      pixelBurst(this, gate === 1 ? DOOR1_X : DOOR2_X, 470, COLORS.neon, 12, 1.2);
      this.tweens.add({ targets: glow, alpha: 0.4, duration: 500 });
    }
    if (gate === 2) {
      if (this.exitCollider) {
        this.exitCollider.destroy();
        this.exitCollider = null;
      }
      if (this.exitBlock) {
        this.exitBlock.destroy();
        this.exitBlock = null;
      }
    }
  }

  private initGroups(): void {
    this.enemyGroup = this.physics.add.group();
    this.bullets = this.physics.add.group({ allowGravity: false });
    this.enemyBullets = this.physics.add.group({ allowGravity: false });
  }

  private spawnEnemies(): void {
    const host = this.makeEnemyHost();
    const placements: Array<{ kind: SchoolEnemy['kind']; x: number; y: number; name: string }> = [
      { kind: 'prefect', x: 820, y: 600, name: STRINGS.act3.enemyPrefect },
      { kind: 'speaker', x: 1280, y: 492, name: STRINGS.act3.enemySpeaker },
      { kind: 'prefect', x: 1680, y: 600, name: STRINGS.act3.enemyPrefect },
      { kind: 'prefect', x: 2260, y: 600, name: STRINGS.act3.enemyPrefect },
      { kind: 'speaker', x: 2860, y: 492, name: STRINGS.act3.enemySpeaker },
      { kind: 'prefect', x: 3060, y: 600, name: STRINGS.act3.enemyPrefect },
      { kind: 'speaker', x: 3520, y: 492, name: STRINGS.act3.enemySpeaker },
      { kind: 'prefect', x: 3820, y: 600, name: STRINGS.act3.enemyPrefect },
    ];
    placements.forEach(({ kind, x, y, name }) => {
      const enemy = new SchoolEnemy(this, x, y, kind, name, host);
      this.enemyGroup.add(enemy);
      this.enemies.push(enemy);
    });
  }

  private makeEnemyHost(): SchoolEnemyHost {
    return {
      getPlayer: () => this.player,
      fireProjectile: (x, y) => this.spawnEnemyProjectile(x, y),
      taunt: (kind, name, x, y) => this.speakEnemyTaunt(kind, name, x, y),
      onDefeated: (enemy) => {
        this.run.stats.enemiesDefeated += 1;
        this.meme.addSmall(MEME.enemyKill);
        const index = this.enemies.indexOf(enemy);
        if (index >= 0) {
          this.enemies.splice(index, 1);
        }
      },
      burstAt: (x, y, color, count) => pixelBurst(this, x, y, color, count),
    };
  }

  private speakEnemyTaunt(kind: SchoolEnemy['kind'], name: string, x: number, y: number): boolean {
    const prefect = kind === 'prefect';
    return voice.speak({
      clip: prefect ? 'prefectStop' : 'speakerGather',
      speaker: name,
      text: prefect ? STRINGS.act3.prefectTaunt : STRINGS.act3.speakerTaunt,
      ownerId: `school-taunt-${kind}`,
      x,
      y,
      color: prefect ? COLORS.warning : COLORS.neon,
      priority: 0,
      dedupeKey: `school-taunt-${kind}`,
    });
  }

  private projectileFrom(
    group: Phaser.Physics.Arcade.Group,
    objectA: unknown,
    objectB: unknown,
  ): Phaser.Physics.Arcade.Image | null {
    const a = objectA as Phaser.GameObjects.GameObject;
    const b = objectB as Phaser.GameObjects.GameObject;
    const target = group.contains(a) ? a : group.contains(b) ? b : null;
    return target as Phaser.Physics.Arcade.Image | null;
  }

  private setupCollisions(): void {
    this.physics.add.collider(this.player, this.solids);
    this.physics.add.collider(this.enemyGroup, this.solids);
    this.physics.add.collider(this.bullets, this.solids, (a, b) => {
      this.projectileFrom(this.bullets, a, b)?.destroy();
    });
    this.physics.add.collider(this.enemyBullets, this.solids, (a, b) => {
      const bullet = this.projectileFrom(this.enemyBullets, a, b);
      if (bullet?.active) {
        pixelBurst(this, bullet.x, bullet.y, COLORS.rust, 2, 0.5);
        bullet.destroy();
      }
    });
    this.physics.add.overlap(this.player, this.enemyGroup, (_, enemyObj) => {
      const enemy = enemyObj as unknown as SchoolEnemy;
      if (!enemy.active || !enemy.isAlive() || this.finished) {
        return;
      }
      this.player.takeDamage(enemy.getContactDamage(), enemy.x);
    });
    this.physics.add.overlap(this.bullets, this.enemyGroup, (bulletObj, enemyObj) => {
      const bullet = bulletObj as Phaser.Physics.Arcade.Image;
      const enemy = enemyObj as unknown as SchoolEnemy;
      if (!bullet.active || !enemy.active || !enemy.isAlive()) {
        return;
      }
      const damage = Number(bullet.getData('damage') ?? PLAYER.bulletDamage);
      enemy.takeHit(damage, bullet.x);
      bullet.destroy();
    });
    this.physics.add.overlap(this.player, this.enemyBullets, (_, bulletObj) => {
      const bullet = bulletObj as Phaser.Physics.Arcade.Image;
      if (!bullet.active || this.finished) {
        return;
      }
      const damage = Number(bullet.getData('damage') ?? 9);
      this.player.takeDamage(damage, bullet.x);
      bullet.destroy();
    });
  }

  private setupHud(): void {
    this.cards = new CardSystem(this, this.makeCardHost(), this.run);
    this.hud = new Hud(this, {
      bossMode: false,
      onUseCard: (index) => {
        if (this.quizOpen || this.rewardOpen || this.finished || this.transitioning) {
          return;
        }
        this.cards.useSlot(index);
      },
    });
    this.hud.updateCards(this.cards.getCards());
    this.hud.updateMeme(this.meme.getValue(), this.meme.isBurstActive(), this.meme.getStreak());
    this.cardsChangedHandler = () => {
      if (this.hud) {
        this.hud.updateCards(this.cards.getCards());
      }
    };
    this.events.on('cards-changed', this.cardsChangedHandler);
  }

  private makeCardHost(): CardHost {
    return {
      healFull: () => {
        this.player.healFull();
        this.run.hp = this.player.getHp();
      },
      grantShield: (durationMs) => this.player.grantShield(durationMs),
      grantAttackSpeed: (multiplier, durationMs) => this.player.grantAttackSpeed(multiplier, durationMs),
      grantDashFree: (durationMs) => this.player.grantDashFree(durationMs),
      grantMoveSpeed: (multiplier, durationMs) => this.player.grantMoveSpeed(multiplier, durationMs),
      freezeBoss: () => {
        this.hud.toast(STRINGS.toasts.noBoss, 'rust');
        return false;
      },
      screenClear: () => this.doScreenClear(),
      summonAlly: (durationMs) => this.summonAlly(durationMs),
      unlockMelee: () => this.unlockMeleeForPlayer(),
      toast: (text, tone) => this.hud.toast(text, tone),
    };
  }

  private unlockMeleeForPlayer(): boolean {
    if (this.run.meleeOwned) {
      return false;
    }
    this.run.meleeOwned = true;
    this.player.unlockMelee();
    this.run.weapon = this.player.getWeaponMode();
    this.hud.updateWeapon(this.player.getWeaponMode(), true);
    this.touch?.setWeaponButtonVisible(true);
    return true;
  }

  private setupTouch(): void {
    if (isTouchDevice()) {
      this.touch = new TouchControls(this, this.player, { onInteract: () => this.tryInteract() });
    }
  }

  private setupCamera(): void {
    this.cameras.main.startFollow(this.player, true, 0.14, 0.14);
    this.cameras.main.setDeadzone(300, 130);
    this.cameras.main.setZoom(1);
  }

  private showIntro(): void {
    const root = this.add.container(GAME_WIDTH / 2, 232);
    root.setScrollFactor(0);
    root.setDepth(450);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.9);
    g.fillRect(-340, -68, 680, 136);
    g.lineStyle(2, COLORS.warning, 0.7);
    g.strokeRect(-340, -68, 680, 136);
    g.fillStyle(COLORS.rust, 0.95);
    g.fillRect(-340, -68, 8, 136);
    const title = this.add.text(0, -35, STRINGS.act3.introTitle, {
      fontFamily: FONTS.display,
      fontSize: '27px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    title.setOrigin(0.5);
    const line = this.add.text(0, 2, STRINGS.act3.introLine, {
      fontFamily: FONTS.body,
      fontSize: '16px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    line.setOrigin(0.5);
    const sub = this.add.text(0, 34, STRINGS.act3.introSub, {
      fontFamily: FONTS.body,
      fontSize: '13px',
      color: CSS.paperDim,
    });
    sub.setOrigin(0.5);
    const tape = makeTape(this, 0, -68, 160, 18, COLORS.warning);
    tape.setRotation(-0.03);
    root.add([g, title, line, sub, tape]);
    voice.speak({
      clip: 'raccoonSchool',
      speaker: '阿浣',
      text: '我只是来送快递的，怎么又被点名了？',
      ownerId: 'raccoon-school',
      x: this.player.x,
      y: this.player.y - 90,
      priority: 1,
      dedupeKey: 'raccoon-school-intro',
      subtitle: false,
    });
    this.tweens.add({
      targets: root,
      alpha: 0,
      y: 92,
      delay: 2800,
      duration: 500,
      ease: 'Sine.easeIn',
      onComplete: () => root.destroy(true),
    });
  }

  private updateInteractions(): void {
    const player = this.player;
    this.nearGate1 = !this.gate1Passed && Math.abs(player.x - DOOR1_X) < 150;
    this.nearGate2 = this.gate1Passed && !this.gate2Passed && Math.abs(player.x - DOOR2_X) < 150;
    this.nearToilet = !this.toiletUsed && Math.abs(player.x - TOILET_X) < 120;
    this.nearExit = Math.abs(player.x - EXIT_X) < 170;

    if (this.quizOpen || this.rewardOpen || this.gateAnimating) {
      this.hud.setHint(null);
      return;
    }

    if (this.nearGate1) {
      this.hud.setHint(this.touch ? STRINGS.act3.gate1Prompt.replace('按 E', '点「交互」') : STRINGS.act3.gate1Prompt);
    } else if (this.nearGate2) {
      this.hud.setHint(this.touch ? STRINGS.act3.gate2Prompt.replace('按 E', '点「交互」') : STRINGS.act3.gate2Prompt);
    } else if (this.nearToilet) {
      this.hud.setHint(this.touch ? STRINGS.act3.toiletPrompt.replace('按 E', '点「交互」') : STRINGS.act3.toiletPrompt);
    } else if (this.nearExit) {
      const prompt = this.gate2Passed ? STRINGS.act3.exitPrompt : STRINGS.act3.exitLocked;
      this.hud.setHint(this.touch ? prompt.replace('按 E', '点「交互」') : prompt);
    } else {
      this.hud.setHint(null);
    }

    if (this.eKey && Phaser.Input.Keyboard.JustDown(this.eKey)) {
      this.tryInteract();
    }
  }

  private tryInteract(): void {
    if (this.quizOpen || this.rewardOpen || this.finished || this.transitioning || this.gateAnimating) {
      return;
    }
    if (this.nearGate1) {
      this.openGateQuiz(1);
    } else if (this.nearGate2) {
      this.openGateQuiz(2);
    } else if (this.nearToilet) {
      this.useToilet();
    } else if (this.nearExit) {
      if (!this.gate2Passed) {
        this.hud.toast(STRINGS.act3.exitLocked, 'rust');
        return;
      }
      this.tryEnterBoss();
    }
  }

  private openGateQuiz(gate: 1 | 2): void {
    this.quizOpen = true;
    this.player.setControlEnabled(false);
    this.player.setVelocity(0, 0);
    this.touch?.setEnabled(false);
    this.hud.setHint(null);
    this.enemies.forEach((enemy) => enemy.setVelocityX(0));
    [...this.enemyBullets.getChildren()].forEach((child) => {
      (child as Phaser.Physics.Arcade.Image).destroy();
    });
    audio.play('paper');

    const prepared = this.quizSystem.prepareDoor(gate === 1 ? 'door_mj_rollcall' : 'door_mj_broadcast');
    let solved = false;
    let failReason: 'wrong' | 'timeout' | null = null;

    this.quizOverlay = new QuizOverlay(this, {
      mode: 'door',
      prepared,
      windowMs: QUIZ.doorWindowMs,
      onResolve: (result) => {
        if (result.correct) {
          solved = true;
          this.run.stats.correct += 1;
          this.quizSystem.markDoorUsed(prepared.question.id);
          const memeResult = this.meme.addCorrect(MEME.doorCorrect);
          if (memeResult.burstStarted) {
            audio.play('burst');
            this.hud.toast(STRINGS.toasts.burst, 'neon');
          }
        } else {
          if (result.timedOut) {
            this.run.stats.timeouts += 1;
            failReason = 'timeout';
          } else {
            this.run.stats.wrong += 1;
            failReason = 'wrong';
          }
          this.meme.registerWrong();
          this.hud.toast(STRINGS.quiz.memoryLost, 'rust');
        }
      },
      onClose: () => {
        this.quizOverlay = null;
        this.quizOpen = false;
        if (solved) {
          this.finishGate(gate);
          return;
        }
        this.player.setControlEnabled(true);
        this.touch?.setEnabled(true);
        this.hud.toast(failReason === 'timeout' ? STRINGS.door.timeout : STRINGS.door.wrong, 'rust');
      },
    });
  }

  private finishGate(gate: 1 | 2): void {
    this.gateAnimating = true;
    if (gate === 1) {
      this.gate1Passed = true;
      this.run.act3Door1Passed = true;
      this.spawnPoint = { x: CHECKPOINT_X, y: 560 };
      this.openGateVisual(1, true);
      this.hud.toast(STRINGS.act3.gate1Done, 'neon');
    } else {
      this.gate2Passed = true;
      this.run.act3Door2Passed = true;
      this.spawnPoint = { x: 3990, y: 560 };
      this.openGateVisual(2, true);
      this.hud.toast(STRINGS.act3.gate2Done, 'neon');
    }
    this.player.heal(Math.round(PLAYER.maxHp * 0.25));
    this.run.hp = this.player.getHp();
    audio.play('door');
    this.time.delayedCall(700, () => {
      this.gateAnimating = false;
      this.showCardReward();
    });
  }

  private useToilet(): void {
    this.toiletUsed = true;
    this.run.act3ToiletUsed = true;
    this.player.heal(Math.round(PLAYER.maxHp * 0.3));
    this.run.hp = this.player.getHp();
    audio.play('card');
    this.hud.toast(STRINGS.act3.toiletUsed, 'neon');
    const footer = this.toiletFooter;
    if (footer) {
      footer.setText('已蹲过');
      footer.setColor(CSS.rust);
    }
    this.cameras.main.flash(120, 75, 227, 200, false);
  }

  private firePlayerShot(x: number, y: number, facing: 1 | -1): void {
    const damage = PLAYER.bulletDamage * this.meme.getDamageMultiplier();
    for (let i = 0; i < PLAYER.pelletsPerShot; i += 1) {
      const spread = Phaser.Math.DegToRad((i - (PLAYER.pelletsPerShot - 1) / 2) * PLAYER.spreadDeg);
      const bullet = this.bullets.create(x, y, TEX.bullet) as Phaser.Physics.Arcade.Image;
      bullet.setDepth(22);
      bullet.setFlipX(facing === -1);
      const body = bullet.body as Phaser.Physics.Arcade.Body;
      body.setAllowGravity(false);
      body.setSize(14, 4);
      bullet.setVelocity(Math.cos(spread) * PLAYER.bulletSpeed * facing, Math.sin(spread) * PLAYER.bulletSpeed * facing);
      bullet.setData('damage', damage);
      bullet.setData('expireAt', this.time.now + PLAYER.bulletLifeMs);
    }
  }

  private spawnEnemyProjectile(x: number, y: number): void {
    if (this.player.isDead()) {
      return;
    }
    const bullet = this.enemyBullets.create(x, y, TEX.orb) as Phaser.Physics.Arcade.Image;
    bullet.setDepth(21);
    bullet.setTint(COLORS.rust);
    const body = bullet.body as Phaser.Physics.Arcade.Body;
    body.setAllowGravity(false);
    body.setSize(14, 14);
    const angle = Math.atan2(this.player.y - y, this.player.x - x);
    bullet.setVelocity(Math.cos(angle) * 320, Math.sin(angle) * 320);
    bullet.setData('damage', 9);
    bullet.setData('expireAt', this.time.now + 4000);
    bullet.setData('spin', Phaser.Math.Between(-4, 4));
  }

  private fireAllyShot(x: number, y: number): void {
    const target = this.enemies.find((enemy) => enemy.active && enemy.isAlive());
    if (!target) {
      return;
    }
    const bullet = this.bullets.create(x, y, TEX.bulletAlly) as Phaser.Physics.Arcade.Image;
    bullet.setDepth(22);
    const body = bullet.body as Phaser.Physics.Arcade.Body;
    body.setAllowGravity(false);
    body.setSize(10, 4);
    const angle = Math.atan2(target.y - y, target.x - x);
    bullet.setVelocity(Math.cos(angle) * 760, Math.sin(angle) * 760);
    bullet.setData('damage', CARD.allyDamage);
    bullet.setData('expireAt', this.time.now + 1200);
  }

  private tickAlly(time: number): void {
    if (this.ally && this.ally.active) {
      this.ally.tick(time);
    } else {
      this.ally = null;
    }
  }

  private summonAlly(durationMs: number): boolean {
    if (this.ally && this.ally.active) {
      this.ally.destroy();
    }
    this.ally = new Ally(
      this,
      this.player,
      durationMs,
      () => this.enemies.some((enemy) => enemy.active && enemy.isAlive()),
      (x, y) => this.fireAllyShot(x, y),
    );
    return true;
  }

  private doScreenClear(): number {
    let cleared = 0;
    this.enemyBullets.getChildren().forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (bullet.active) {
        bullet.destroy();
        cleared += 1;
      }
    });
    this.enemies.forEach((enemy) => {
      if (enemy.active && enemy.isAlive()) {
        enemy.takeHit(CARD.screenClearDamage, enemy.x);
      }
    });
    this.cameras.main.flash(160, 75, 227, 200, false);
    return cleared;
  }

  private cleanupProjectiles(time: number): void {
    this.bullets.getChildren().forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (!bullet.active) {
        return;
      }
      const expire = Number(bullet.getData('expireAt') ?? 0);
      if (time > expire || bullet.x < -100 || bullet.x > SCHOOL_WIDTH + 100) {
        bullet.destroy();
      }
    });
    this.enemyBullets.getChildren().forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (!bullet.active) {
        return;
      }
      const expire = Number(bullet.getData('expireAt') ?? 0);
      bullet.setAngle(bullet.angle + Number(bullet.getData('spin') ?? 2));
      if (time > expire || bullet.y > 820) {
        bullet.destroy();
      }
    });
  }

  private updateRunDust(time: number): void {
    const body = this.player.body as Phaser.Physics.Arcade.Body;
    const grounded = body.blocked.down || body.touching.down;
    if (grounded && Math.abs(body.velocity.x) > 80 && time - this.lastRunDust > 150) {
      this.lastRunDust = time;
      const dust = this.add.image(this.player.x - this.player.getFacing() * 18, this.player.y + 32, TEX.dust);
      dust.setDepth(18);
      dust.setTint(COLORS.paperDim);
      dust.setAlpha(0.45);
      this.tweens.add({
        targets: dust,
        x: dust.x - this.player.getFacing() * 20,
        y: dust.y - 10,
        alpha: 0,
        duration: 300,
        onComplete: () => dust.destroy(),
      });
    }
  }

  private spawnDashDust(x: number, y: number): void {
    const image = this.add.image(x, y, TEX.dust);
    image.setDepth(19);
    image.setTint(COLORS.neon);
    image.setAlpha(0.55);
    image.setScale(1.4);
    this.tweens.add({ targets: image, alpha: 0, scale: 0.4, duration: 220, onComplete: () => image.destroy() });
  }

  private spawnJumpDust(doubleJump: boolean): void {
    pixelBurst(this, this.player.x, this.player.y + 30, doubleJump ? COLORS.neon : COLORS.paperDim, doubleJump ? 7 : 4, 0.6);
  }

  private showCardReward(): void {
    if (this.rewardOpen) {
      return;
    }
    this.rewardOpen = true;
    this.selectingReward = false;
    this.hud.setHint(null);
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);

    const options = shuffle(CARDS).slice(0, 3);
    const root = this.add.container(0, 0);
    root.setScrollFactor(0);
    root.setDepth(UI.overlayDepth + 20);
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.coal, 0.7);
    dim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(dim);
    const panel = paperPanel(this, GAME_WIDTH / 2, GAME_HEIGHT / 2, 980, 500, {
      fill: COLORS.paper,
      jitter: 5,
    });
    root.add(panel);
    const supplyLabel = this.add.text(GAME_WIDTH / 2 - 454, 126, 'CAMPUS SUPPLY // 签收单', {
      fontFamily: FONTS.mono,
      fontSize: '12px',
      color: CSS.coal,
    });
    supplyLabel.setAlpha(0.55);
    root.add(supplyLabel);
    const title = glitchText(this, GAME_WIDTH / 2, 148, STRINGS.door.rewardTitle, {
      fontFamily: FONTS.display,
      fontSize: '34px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    root.add(title);
    const sub = this.add.text(GAME_WIDTH / 2, 180, STRINGS.door.rewardSubtitle, {
      fontFamily: FONTS.body,
      fontSize: '14px',
      color: CSS.coal,
    });
    sub.setOrigin(0.5);
    sub.setAlpha(0.7);
    root.add(sub);

    const centers = [430, 640, 850];
    const cardContainers: Phaser.GameObjects.Container[] = [];
    options.forEach((card, index) => {
      const container = this.makeRewardCard(card, centers[index] ?? 640, 380, index, root, options, cardContainers);
      cardContainers.push(container);
    });

    const hint = this.add.text(GAME_WIDTH / 2, 566, '数字键 1 / 2 / 3 选择 · 点击卡片签收 · 卡槽最多 3 张', {
      fontFamily: FONTS.mono,
      fontSize: '11px',
      color: CSS.coal,
    });
    hint.setOrigin(0.5);
    hint.setAlpha(0.6);
    root.add(hint);
    if (this.run.cards.length >= CARD.maxSlots) {
      const warning = this.add.text(GAME_WIDTH / 2, 594, STRINGS.door.rewardFull, {
        fontFamily: FONTS.body,
        fontSize: '10px',
        color: CSS.rust,
      });
      warning.setOrigin(0.5);
      warning.setAlpha(0.75);
      root.add(warning);
    }
    this.rewardRoot = root;

    const choose = (index: number) => this.chooseReward(options, index, cardContainers);
    const keyboard = this.input.keyboard;
    if (keyboard) {
      const bindings: Array<[string, () => void]> = [
        ['keydown-ONE', () => choose(0)],
        ['keydown-TWO', () => choose(1)],
        ['keydown-THREE', () => choose(2)],
      ];
      bindings.forEach(([event, handler]) => {
        keyboard.on(event, handler);
        this.rewardCleanups.push(() => keyboard.off(event, handler));
      });
    }
    this.events.once('shutdown', () => this.cleanupReward());
  }

  private makeRewardCard(
    card: CardDef,
    x: number,
    y: number,
    index: number,
    root: Phaser.GameObjects.Container,
    options: CardDef[],
    allContainers: Phaser.GameObjects.Container[],
  ): Phaser.GameObjects.Container {
    const container = this.add.container(x, y);
    const color = parseInt(card.color.replace('#', ''), 16);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.3);
    g.fillRect(-91, -159, 192, 332);
    g.fillStyle(COLORS.coalSoft, 1);
    g.fillRect(-96, -166, 192, 332);
    g.lineStyle(3, COLORS.paper, 0.9);
    g.strokeRect(-96, -166, 192, 332);
    g.fillStyle(color, 0.95);
    g.fillRect(-96, -166, 192, 22);
    g.fillStyle(COLORS.paper, 0.16);
    g.fillRect(-76, -126, 152, 3);
    g.fillStyle(COLORS.coal, 0.6);
    g.fillRect(-76, 66, 152, 40);
    g.lineStyle(2, COLORS.warning, 0.7);
    g.strokeRect(-76, 66, 152, 40);
    const keyLabel = this.add.text(0, -155, `[ ${index + 1} ]`, {
      fontFamily: FONTS.mono,
      fontSize: '12px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    keyLabel.setOrigin(0.5);
    const name = this.add.text(0, -94, card.name, {
      fontFamily: FONTS.display,
      fontSize: '26px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    name.setOrigin(0.5);
    const desc = this.add.text(0, -30, card.desc, {
      fontFamily: FONTS.body,
      fontSize: '13px',
      color: CSS.paper,
      align: 'center',
      lineSpacing: 6,
      wordWrap: { width: 152 },
    });
    desc.setOrigin(0.5, 0.5);
    const quote = this.add.text(0, 87, card.quote, {
      fontFamily: FONTS.body,
      fontSize: '11px',
      color: CSS.warning,
      align: 'center',
      wordWrap: { width: 134 },
    });
    quote.setOrigin(0.5);
    const cardStamp = stamp(this, 0, 128, card.stamp, {
      color: COLORS.rust,
      fontSize: 13,
      angle: -0.06,
      alpha: 0.7,
    });
    const zone = this.add.zone(0, 0, 192, 332).setInteractive({ useHandCursor: true }).setScrollFactor(0);
    zone.on('pointerover', () => {
      if (!this.selectingReward) {
        container.setScale(1.025);
        g.lineStyle(3, COLORS.neon, 1);
        g.strokeRect(-96, -166, 192, 332);
      }
    });
    zone.on('pointerout', () => {
      if (!this.selectingReward) {
        container.setScale(1);
        g.lineStyle(3, COLORS.paper, 0.9);
        g.strokeRect(-96, -166, 192, 332);
      }
    });
    zone.on('pointerup', () => {
      if (!this.selectingReward) {
        this.chooseReward(options, index, allContainers);
      }
    });
    container.add([g, keyLabel, name, desc, quote, cardStamp, zone]);
    container.setRotation((index - 1) * 0.012);
    root.add(container);
    return container;
  }

  private chooseReward(
    options: CardDef[],
    index: number,
    containers: Phaser.GameObjects.Container[],
  ): void {
    if (!this.rewardOpen || this.selectingReward) {
      return;
    }
    this.selectingReward = true;
    this.rewardCleanups.forEach((cleanup) => cleanup());
    this.rewardCleanups = [];

    const chosen = options[index];
    if (!chosen) {
      this.selectingReward = false;
      return;
    }
    const container = containers[index];
    if (container) {
      this.tweens.add({
        targets: container,
        scale: 1.08,
        alpha: 0.6,
        duration: 180,
        ease: 'Sine.easeOut',
      });
    }
    this.cards.acquire(chosen.id);
    this.run.hp = this.player.getHp();
    audio.play('card');
    pixelBurst(this, GAME_WIDTH / 2, 380, COLORS.warning, 12, 1.2);
    const accepted = stamp(this, GAME_WIDTH / 2, 540, '签收成功', {
      color: COLORS.rust,
      fontSize: 30,
      angle: -0.08,
      alpha: 0.9,
    });
    this.rewardRoot?.add(accepted);
    accepted.setDepth(4);
    this.time.delayedCall(360, () => {
      this.closeReward();
      this.time.delayedCall(1000, () => this.hud.toast(chosen.quote, 'neon'));
    });
  }

  private closeReward(): void {
    this.rewardCleanups.forEach((cleanup) => cleanup());
    this.rewardCleanups = [];
    if (this.rewardRoot) {
      this.rewardRoot.destroy(true);
      this.rewardRoot = null;
    }
    this.rewardOpen = false;
    this.selectingReward = false;
    if (!this.finished && !this.transitioning) {
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
    }
  }

  private cleanupReward(): void {
    this.rewardCleanups.forEach((cleanup) => cleanup());
    this.rewardCleanups = [];
  }

  private tryEnterBoss(): void {
    if (this.transitioning || this.finished) {
      return;
    }
    this.transitioning = true;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setHint(null);
    this.run.hp = this.player.getHp();
    this.meme.sync(this.run);
    this.run.cards = [...this.run.cards];
    audio.play('door');
    this.cameras.main.flash(180, 232, 178, 58, false);
    this.cameras.main.fadeOut(420, 23, 19, 16);
    this.time.delayedCall(440, () => {
      this.scene.start('SchoolBoss');
    });
  }

  private handleFall(): void {
    if (this.respawning || this.finished) {
      return;
    }
    this.respawning = true;
    this.pendingReason = '跑操掉队，摔出跑道';
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.toast(this.pendingReason, 'rust');
    this.player.takeDamage(PLAYER.fallRespawnDamage);
    if (this.finished) {
      return;
    }
    this.cameras.main.fadeOut(160, 23, 19, 16);
    this.time.delayedCall(230, () => {
      if (this.finished) {
        return;
      }
      this.player.applyRespawn(this.spawnPoint.x, this.spawnPoint.y, 1200);
      this.cameras.main.fadeIn(200, 23, 19, 16);
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
      this.respawning = false;
      this.pendingReason = '早八点名未通过';
    });
  }

  private handleDeath(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setHint(null);
    audio.play('defeat');
    this.cameras.main.shake(240, 0.015);
    this.cameras.main.flash(180, 168, 58, 34, false);
    const marker = glitchText(this, this.player.x, this.player.y - 96, STRINGS.misc.died, {
      fontFamily: FONTS.display,
      fontSize: '30px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    marker.setDepth(150);
    this.tweens.add({ targets: marker, alpha: 0, y: marker.y - 30, delay: 900, duration: 400 });
    this.time.delayedCall(1500, () => this.goResult(this.pendingReason));
  }

  private goResult(reason: string): void {
    this.run.hp = Math.max(0, this.player.getHp());
    this.meme.sync(this.run);
    const payload: ResultPayload = {
      act: 3,
      victory: false,
      timeMs: elapsedMs(this.run),
      stats: { ...this.run.stats },
      cards: [...this.run.cards],
      reason,
    };
    audio.setMusic('result');
    this.cameras.main.fadeOut(260, 23, 19, 16);
    this.time.delayedCall(280, () => {
      this.scene.start('Result', { payload, record: true });
    });
  }

  private cleanupScene(): void {
    voice.stopAll();
    voice.setPresenter(null);
    if (this.cardsChangedHandler) {
      this.events.off('cards-changed', this.cardsChangedHandler);
      this.cardsChangedHandler = null;
    }
    this.rewardCleanups.forEach((cleanup) => cleanup());
    this.rewardCleanups = [];
    this.quizOverlay = null;
  }
}
