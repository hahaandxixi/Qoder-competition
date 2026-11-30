import Phaser from 'phaser';
import {
  BOSS,
  CARD,
  COMBAT,
  GAME_HEIGHT,
  GAME_WIDTH,
  MELEE,
  MEME,
  PLAYER,
  QUIZ,
} from '../config/balance';
import { COLORS, CSS, FONTS, TEX } from '../config/theme';
import { BOSS_HUANG, STRINGS } from '../data';
import type { BossAttackId, BossPhase, ResultPayload, RunState } from '../types/game';
import {
  addFloatingLine,
  addHotTag,
  addScanlines,
  damagePopup,
  glitchText,
  makeTape,
  pixelBurst,
  spawnDizzyStars,
  speechBubble,
  stamp,
} from '../art/uiKit';
import { Player, type PlayerCallbacks } from '../entities/Player';
import { Boss } from '../entities/Boss';
import { Ally } from '../entities/Ally';
import { Hud } from '../ui/Hud';
import { QuizOverlay } from '../ui/QuizOverlay';
import { TouchControls, isTouchDevice } from '../ui/TouchControls';
import { Viewfinder } from '../ui/Viewfinder';
import { CardSystem, type CardHost } from '../systems/CardSystem';
import { MemeMeter } from '../systems/MemeMeter';
import { QuizSystem } from '../systems/QuizSystem';
import { elapsedMs, getRunState } from '../systems/RunState';
import { audio } from '../systems/AudioSystem';
import { voice } from '../systems/VoiceSystem';

const BOSS_HOVER_X = 930;
const BOSS_HOVER_Y = 500;
const ARENA_FLOOR_Y = 636;

export class WastelandBossScene extends Phaser.Scene {
  private run!: RunState;
  private player!: Player;
  private boss!: Boss;
  private hud!: Hud;
  private touch: TouchControls | null = null;
  private meme!: MemeMeter;
  private cards!: CardSystem;
  private readonly quizSystem = new QuizSystem();
  private quizOverlay: QuizOverlay | null = null;
  private ally: Ally | null = null;
  private bullets!: Phaser.Physics.Arcade.Group;
  private bossProjectiles!: Phaser.Physics.Arcade.Group;
  private floor!: Phaser.GameObjects.Rectangle;
  private fightStarted = false;
  private finished = false;
  private transitioning = false;
  private parryActive = false;
  private parryUsedThisPhase = false;
  private attackBusy = false;
  private fakeVictoryDone = false;
  private fakeVictoryActive = false;
  private fakeVictoryLever: Phaser.GameObjects.Container | null = null;
  private pendingFakeVictory = false;
  private attackEpoch = 0;
  private nextAttackAt = 0;
  private nextSpecialAt = 0;
  private lastAttack: BossAttackId | null = null;
  private pendingCardId: string | null = null;
  private pendingPhase: BossPhase | null = null;
  private specialDim: Phaser.GameObjects.Graphics | null = null;
  private specialProps: Phaser.GameObjects.Container | null = null;
  private specialEpoch = 0;
  private firstViewfinder = true;
  private pendingReason = STRINGS.act2.deathReason;
  private cardsChangedHandler: (() => void) | null = null;
  private activeViewfinder: Viewfinder | null = null;
  private activeDrone: Phaser.GameObjects.Image | null = null;
  private activeNet: Phaser.GameObjects.Container | null = null;
  private introActive = false;
  private introEpoch = 0;
  private introWorld: Phaser.GameObjects.Container | null = null;
  private introUi: Phaser.GameObjects.Container | null = null;
  private introSkipHandler: (() => void) | null = null;
  private retryTakePending = false;

  constructor() {
    super('WastelandBoss');
  }

  create(): void {
    this.fightStarted = false;
    this.finished = false;
    this.transitioning = false;
    this.parryActive = false;
    this.parryUsedThisPhase = false;
    this.attackBusy = false;
    this.fakeVictoryDone = false;
    this.fakeVictoryActive = false;
    this.fakeVictoryLever = null;
    this.pendingFakeVictory = false;
    this.attackEpoch = 0;
    this.nextAttackAt = 0;
    this.nextSpecialAt = 0;
    this.lastAttack = null;
    this.pendingCardId = null;
    this.pendingPhase = null;
    this.specialDim = null;
    this.specialProps = null;
    this.specialEpoch = 0;
    this.firstViewfinder = true;
    this.pendingReason = STRINGS.act2.deathReason;
    this.ally = null;
    this.quizOverlay = null;
    this.cardsChangedHandler = null;
    this.activeViewfinder = null;
    this.activeDrone = null;
    this.activeNet = null;
    this.introActive = false;
    this.introEpoch = 0;
    this.introWorld = null;
    this.introUi = null;
    this.introSkipHandler = null;
    this.retryTakePending = this.registry.get('act2TakeLinePending') === true;
    this.registry.remove('act2TakeLinePending');

    this.run = getRunState(this);
    this.run.act = 2;
    if (this.run.hp <= 0) {
      this.run.hp = Math.max(1, Math.round(PLAYER.maxHp * 0.6));
    }

    this.physics.world.setBounds(0, 0, GAME_WIDTH, 1000);
    this.cameras.main.setBounds(0, 0, GAME_WIDTH, GAME_HEIGHT);
    this.cameras.main.fadeIn(280, 23, 19, 16);
    audio.resetSceneMix();
    audio.setMusic('boss');
    voice.preloadAll();

    this.buildArena();
    this.player = new Player(this, 220, 560, this.run.hp, this.makePlayerCallbacks());
    this.player.applyProgression(this.run.meleeOwned === true, this.run.weapon);
    this.meme = new MemeMeter(this.run);
    this.boss = new Boss(this, BOSS_HOVER_X, BOSS_HOVER_Y, this.makeBossHost(), {
      config: BOSS_HUANG,
      texture: TEX.wastelandBoss,
      glitchTexture: TEX.wastelandBossGlitch,
      glitchTint: COLORS.warning,
      bodyWidth: 96,
      bodyHeight: 172,
      bodyOffsetX: 42,
      bodyOffsetY: 36,
    });
    const introSeen = this.registry.get('act2IntroSeen') === true;
    this.boss.setInvulnerable(introSeen ? 600 : BOSS.introMs + 800);
    this.bullets = this.physics.add.group({ allowGravity: false });
    this.bossProjectiles = this.physics.add.group({ allowGravity: false });
    this.setupCollisions();
    this.setupHud();
    this.setupTouch();
    this.touch?.setWeaponButtonVisible(this.player.hasMelee());
    this.setupAmbient();

    if (introSeen) {
      this.boss.setPresentationVisible(true);
      this.setupCamera();
      this.startFight();
    } else {
      this.playIntro();
    }
    addScanlines(this, 90);
    this.events.once('shutdown', () => this.cleanupScene());
  }

  override update(time: number, delta: number): void {
    if (!this.player) {
      return;
    }
    if (!this.finished) {
      this.player.tick(time, delta);
      audio.setTension(this.player.getHp() <= this.player.getMaxHp() * PLAYER.lowHpRatio);
      this.quizOverlay?.update(delta);
      this.boss.tick(time);
      this.tickAlly(time);
      this.cleanupProjectiles(time);
      this.hud.updatePlayer(this.player.getHp(), this.player.getMaxHp());
      this.hud.updateWeapon(this.player.getWeaponMode(), this.player.hasMelee());
      this.hud.updateMeme(this.meme.getValue(), this.meme.isBurstActive(), this.meme.getStreak());
      if (!this.fakeVictoryActive && !this.boss.isAwaitingSecondBar() && !this.quizOverlay) {
        this.hud.updateBoss(
          this.boss.config.name,
          this.boss.config.title,
          this.boss.getHp(),
          this.boss.getMaxHp(),
          this.boss.getPhaseNumber(),
          this.boss.getMaxPhases(),
          this.boss.getBar(),
          this.boss.getTotalBars(),
        );
      }
      this.cards.update(delta);
      this.hud.updateActiveEffects(this.cards.getActiveEffects());
      this.meme.update(delta);
      this.run.hp = this.player.getHp();
      this.meme.sync(this.run);
      this.run.cards = [...this.run.cards];

      if (
        this.fightStarted &&
        !this.fakeVictoryActive &&
        !this.pendingFakeVictory &&
        !this.parryActive &&
        !this.boss.isDead() &&
        !this.boss.isAwaitingSecondBar() &&
        !this.boss.isStaggered(time) &&
        !this.attackBusy
      ) {
        const phase = this.boss.getPhaseConfig();
        if (phase.special && !this.parryUsedThisPhase && time >= this.nextSpecialAt) {
          this.startParry(phase);
        } else if (time >= this.nextAttackAt) {
          this.performAttack(time);
        }
      }
    }
  }

  private makePlayerCallbacks(): PlayerCallbacks {
    return {
      fireShot: (x, y, facing) => this.firePlayerShot(x, y, facing),
      meleeHit: (x, y, facing, damage) => this.performMeleeHit(x, y, facing, damage),
      dashTrail: (x, y) => this.spawnDashDust(x, y),
      jumped: (doubleJump) => {
        pixelBurst(this, this.player.x, this.player.y + 30, doubleJump ? COLORS.neon : COLORS.paperDim, doubleJump ? 7 : 4, 0.6);
      },
      damaged: (amount, hp) => {
        this.run.hp = hp;
        this.cameras.main.shake(120, 0.007);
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
    this.clearBossProjectilesNear(x, y, MELEE.clearRadius);
    if (this.boss.isDead() || this.boss.isAwaitingSecondBar()) {
      return;
    }
    const total = Math.round(damage * this.meme.getDamageMultiplier());
    const dx = this.boss.x - x;
    const inFront = facing > 0 ? dx >= -30 : dx <= 30;
    if (!inFront || Math.abs(dx) > MELEE.reach + 74 || Math.abs(this.boss.y - y) > 130) {
      return;
    }
    const dealt = this.boss.takeDamage(total);
    if (dealt <= 0) {
      return;
    }
    damagePopup(this, this.boss.x, this.boss.y - 96, `-${dealt}`, COLORS.warning, 30);
    pixelBurst(this, x + facing * 26, y, COLORS.warning, 8, 0.9);
    pixelBurst(this, x + facing * 30, y - 6, COLORS.paper, 5, 0.7);
    this.cameras.main.shake(90, COMBAT.cameraShakeLight);
    this.stunBossWithBeer();
    this.physics.world.pause();
    this.time.delayedCall(COMBAT.hitstopLightMs, () => this.physics.world.resume());
  }

  private stunBossWithBeer(): void {
    if (this.parryActive || this.finished || this.boss.isDead() || this.boss.isAwaitingSecondBar()) {
      return;
    }
    this.boss.setStagger(MELEE.stunMs, COLORS.warning);
    this.nextAttackAt = this.time.now + MELEE.stunMs + 900;
    spawnDizzyStars(this, this.boss.x, this.boss.y - 104, MELEE.stunMs);
    this.hud.toast(STRINGS.boss.meleeStun, 'neon');
  }

  private clearBossProjectilesNear(x: number, y: number, radius: number): void {
    [...this.bossProjectiles.getChildren()].forEach((child) => {
      const orb = child as Phaser.Physics.Arcade.Image;
      if (!orb.active) {
        return;
      }
      if (Math.abs(orb.x - x) <= radius && Math.abs(orb.y - y) <= radius) {
        pixelBurst(this, orb.x, orb.y, COLORS.paperDim, 3, 0.6);
        orb.destroy();
      }
    });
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

  private buildArena(): void {
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.islandSky).setDisplaySize(GAME_WIDTH, GAME_HEIGHT);
    const overlay = this.add.graphics();
    overlay.fillStyle(COLORS.coal, 0.3);
    overlay.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    overlay.fillStyle(COLORS.warning, 0.06);
    overlay.fillTriangle(760, 110, 1280, 0, 1280, 470);
    overlay.fillStyle(COLORS.rust, 0.2);
    overlay.fillRect(0, 558, GAME_WIDTH, 82);
    overlay.fillStyle(COLORS.paperDark, 0.55);
    overlay.fillRect(0, 558, GAME_WIDTH, 3);
    overlay.lineStyle(2, COLORS.paper, 0.1);
    for (let x = 0; x < GAME_WIDTH; x += 84) {
      overlay.lineBetween(x, 596, x + 38, 636);
    }

    const ground = this.add.graphics();
    ground.setDepth(9);
    ground.fillStyle(0x2b322a, 1);
    ground.fillRect(0, ARENA_FLOOR_Y, GAME_WIDTH, 84);
    ground.fillStyle(0x59614b, 1);
    ground.fillRect(0, ARENA_FLOOR_Y, GAME_WIDTH, 17);
    ground.fillStyle(0x7c8562, 0.85);
    ground.fillRect(0, ARENA_FLOOR_Y, GAME_WIDTH, 5);
    ground.fillStyle(COLORS.coal, 0.6);
    for (let x = 30; x < GAME_WIDTH; x += 118) {
      ground.fillRect(x, ARENA_FLOOR_Y + 24, 52 + (x % 4) * 12, 3);
      ground.fillRect(x + 18, ARENA_FLOOR_Y + 38, 30, 2);
    }
    ground.fillStyle(0x3d463b, 0.9);
    for (let x = 16; x < GAME_WIDTH; x += 96) {
      ground.fillTriangle(x, ARENA_FLOOR_Y + 84, x + 22, ARENA_FLOOR_Y + 62, x + 44, ARENA_FLOOR_Y + 84);
    }
    ground.fillStyle(COLORS.warning, 0.4);
    ground.fillRect(606, ARENA_FLOOR_Y + 7, 160, 3);

    this.floor = this.add.rectangle(GAME_WIDTH / 2, 678, GAME_WIDTH, 84, 0x000000, 0);
    this.physics.add.existing(this.floor, true);

    const props = this.add.graphics();
    props.setDepth(4);
    props.fillStyle(COLORS.coal, 0.86);
    props.fillRect(1108, 470, 12, 168);
    props.fillRect(1172, 470, 12, 168);
    props.fillRect(1040, 470, 220, 14);
    props.fillStyle(COLORS.coal, 0.7);
    props.fillRect(1140, 484, 14, 140);
    props.fillStyle(0x4b5642, 0.8);
    props.fillRect(1056, 486, 172, 48);
    props.lineStyle(2, COLORS.paper, 0.18);
    props.strokeRect(1056, 486, 172, 48);
    props.fillStyle(COLORS.rust, 0.75);
    props.fillRect(1056, 486, 172, 4);
    props.fillStyle(0x3d463b, 0.9);
    props.fillRect(80, 534, 170, 102);
    props.fillStyle(0x59614b, 0.8);
    props.fillRect(80, 534, 170, 8);
    props.lineStyle(2, COLORS.coal, 0.7);
    props.strokeRect(80, 534, 170, 102);
    props.fillStyle(COLORS.warning, 0.7);
    props.fillRect(80, 534, 8, 102);
    props.fillStyle(COLORS.coal, 0.4);
    for (let x = 98; x < 244; x += 28) {
      props.lineBetween(x, 544, x - 14, 630);
    }

    const cable = this.add.graphics();
    cable.setDepth(5);
    cable.lineStyle(2, COLORS.coal, 0.75);
    cable.beginPath();
    cable.moveTo(0, 246);
    cable.lineTo(600, 268);
    cable.lineTo(GAME_WIDTH, 240);
    cable.strokePath();
    cable.lineStyle(1, COLORS.paperDark, 0.45);
    cable.beginPath();
    cable.moveTo(0, 252);
    cable.lineTo(600, 274);
    cable.lineTo(GAME_WIDTH, 246);
    cable.strokePath();
    cable.fillStyle(COLORS.warning, 0.8);
    cable.fillCircle(600, 268, 6);
    cable.lineStyle(2, COLORS.warning, 0.55);
    cable.lineBetween(600, 268, 610, 336);
    cable.fillStyle(COLORS.paper, 0.85);
    cable.fillRect(562, 336, 96, 58);
    cable.lineStyle(2, COLORS.coal, 0.7);
    cable.strokeRect(562, 336, 96, 58);
    cable.fillStyle(COLORS.rust, 0.8);
    cable.fillRect(562, 336, 96, 5);
    const hanging = this.add.text(610, 366, '唯一退路', {
      fontFamily: FONTS.display,
      fontSize: '15px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    hanging.setOrigin(0.5);
    hanging.setDepth(6);

    const canopy = this.add.container(1026, 300);
    canopy.setDepth(4);
    const tarp = this.add.graphics();
    tarp.fillStyle(0x4b5642, 0.86);
    tarp.fillPoints(
      [
        new Phaser.Geom.Point(-150, -54),
        new Phaser.Geom.Point(130, -86),
        new Phaser.Geom.Point(176, -12),
        new Phaser.Geom.Point(124, -20),
        new Phaser.Geom.Point(76, 30),
        new Phaser.Geom.Point(28, -8),
        new Phaser.Geom.Point(-24, 24),
        new Phaser.Geom.Point(-58, -10),
        new Phaser.Geom.Point(-120, 6),
      ],
      true,
    );
    tarp.lineStyle(2, COLORS.paper, 0.22);
    tarp.strokePoints(
      [
        new Phaser.Geom.Point(-150, -54),
        new Phaser.Geom.Point(130, -86),
        new Phaser.Geom.Point(176, -12),
        new Phaser.Geom.Point(124, -20),
        new Phaser.Geom.Point(76, 30),
        new Phaser.Geom.Point(28, -8),
        new Phaser.Geom.Point(-24, 24),
        new Phaser.Geom.Point(-58, -10),
        new Phaser.Geom.Point(-120, 6),
      ],
      true,
    );
    tarp.lineStyle(2, COLORS.coal, 0.5);
    tarp.lineBetween(-140, -60, -190, -170);
    tarp.lineBetween(130, -88, 180, -190);
    canopy.add(tarp);
    const leak = this.add.text(52, -42, '雨棚 · 漏水', {
      fontFamily: FONTS.mono,
      fontSize: '9px',
      color: CSS.paperDim,
    });
    canopy.add(leak);

    const truck = this.add.container(958, 608);
    truck.setDepth(8);
    const tg = this.add.graphics();
    tg.fillStyle(COLORS.coal, 0.24);
    tg.fillEllipse(0, 30, 130, 16);
    tg.fillStyle(0x6e5a3f, 1);
    tg.fillRect(-58, -36, 116, 66);
    tg.fillStyle(0x8a7351, 1);
    tg.fillRect(-58, -36, 116, 8);
    tg.lineStyle(2, COLORS.coal, 0.8);
    tg.strokeRect(-58, -36, 116, 66);
    tg.fillStyle(COLORS.warning, 0.7);
    tg.fillRect(-8, -36, 16, 66);
    truck.add(tg);

    const drone = this.add.image(1140, 190, TEX.drone);
    drone.setDepth(30);
    drone.setScale(1.5);
    this.tweens.add({
      targets: drone,
      y: 174,
      angle: 5,
      duration: 1500,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.easeInOut',
    });

    for (let i = 0; i < 22; i += 1) {
      const dust = this.add.image(
        Phaser.Math.Between(40, GAME_WIDTH - 40),
        Phaser.Math.Between(150, 560),
        TEX.dust,
      );
      dust.setDepth(-5);
      dust.setTint(i % 3 === 0 ? COLORS.warning : COLORS.paper);
      dust.setAlpha(Phaser.Math.FloatBetween(0.05, 0.16));
      this.tweens.add({
        targets: dust,
        x: dust.x + Phaser.Math.Between(80, 180),
        y: dust.y - Phaser.Math.Between(20, 70),
        alpha: 0,
        duration: Phaser.Math.Between(2600, 5600),
        repeat: -1,
        delay: Phaser.Math.Between(0, 2200),
        onRepeat: () => {
          dust.setPosition(Phaser.Math.Between(20, GAME_WIDTH - 120), Phaser.Math.Between(200, 560));
          dust.setAlpha(Phaser.Math.FloatBetween(0.05, 0.16));
        },
      });
    }

    const liveLeft = addHotTag(this, 170, 96, '荒野直播中', COLORS.warning, -0.03);
    liveLeft.setScrollFactor(0);
    liveLeft.setDepth(95);
    const liveRight = addHotTag(this, 1110, 96, '#这是好事呀#', COLORS.neon, 0.025);
    liveRight.setScrollFactor(0);
    liveRight.setDepth(95);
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
    this.physics.add.collider(this.player, this.floor);
    this.physics.add.collider(this.bullets, this.floor, (a, b) => {
      this.projectileFrom(this.bullets, a, b)?.destroy();
    });
    this.physics.add.collider(this.bossProjectiles, this.floor, (a, b) => {
      const gear = this.projectileFrom(this.bossProjectiles, a, b);
      if (gear?.active) {
        pixelBurst(this, gear.x, gear.y, COLORS.warning, 3, 0.6);
        gear.destroy();
      }
    });
    this.physics.add.overlap(this.bullets, this.boss, (a, b) => {
      const bullet = this.projectileFrom(this.bullets, a, b);
      if (!bullet || !bullet.active || this.boss.isDead() || this.finished) {
        return;
      }
      const damage = Number(bullet.getData('damage') ?? PLAYER.bulletDamage);
      this.boss.takeDamage(damage);
      this.meme.addSmall(MEME.bossHitGain);
      pixelBurst(this, bullet.x, bullet.y, COLORS.warning, 3, 0.6);
      bullet.destroy();
    });
    this.physics.add.overlap(this.bossProjectiles, this.player, (a, b) => {
      const projectile = this.projectileFrom(this.bossProjectiles, a, b);
      if (!projectile || !projectile.active || this.finished) {
        return;
      }
      const damage = Number(projectile.getData('damage') ?? 10);
      if (this.player.takeDamage(damage, projectile.x) > 0) {
        this.cameras.main.shake(100, 0.006);
      }
      projectile.destroy();
    });
    this.physics.add.overlap(this.player, this.boss, () => {
      if (this.finished || this.boss.isDead()) {
        return;
      }
      const actual = this.player.takeDamage(BOSS.contactDamage, this.boss.x);
      if (actual > 0) {
        this.cameras.main.shake(120, 0.008);
      }
    });
  }

  private setupHud(): void {
    this.cards = new CardSystem(this, this.makeCardHost(), this.run);
    this.hud = new Hud(this, {
      bossMode: true,
      onUseCard: (index) => {
        if (this.finished || this.transitioning || this.introActive || this.parryActive) {
          return;
        }
        this.cards.useSlot(index);
      },
    });
    this.hud.updateCards(this.cards.getCards());
    this.hud.updateMeme(this.meme.getValue(), this.meme.isBurstActive(), this.meme.getStreak());
    this.hud.updateBoss(
      this.boss.config.name,
      this.boss.config.title,
      this.boss.getHp(),
      this.boss.getMaxHp(),
      this.boss.getPhaseNumber(),
      this.boss.getMaxPhases(),
      this.boss.getBar(),
      this.boss.getTotalBars(),
    );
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
      freezeBoss: (durationMs) => this.freezeBoss(durationMs),
      screenClear: () => this.doScreenClear(),
      summonAlly: (durationMs) => this.summonAlly(durationMs),
      unlockMelee: () => this.unlockMeleeForPlayer(),
      toast: (text, tone) => this.hud.toast(text, tone),
    };
  }

  private freezeBoss(durationMs: number): boolean {
    if (this.boss.isDead() || this.finished) {
      return false;
    }
    this.boss.setStagger(durationMs);
    this.hud.toast('荒哥被画地为牢。', 'neon');
    return true;
  }

  private doScreenClear(): number {
    const count = this.bossProjectiles.getChildren().filter((child) => child.active).length;
    this.clearBossProjectiles();
    if (!this.boss.isDead() && !this.finished) {
      this.boss.takeDamage(18);
    }
    this.cameras.main.flash(160, 232, 178, 58, false);
    return count;
  }

  private setupTouch(): void {
    if (isTouchDevice()) {
      this.touch = new TouchControls(this, this.player);
    }
  }

  private setupCamera(): void {
    this.cameras.main.startFollow(this.player, true, 0.14, 0.14);
    this.cameras.main.setDeadzone(300, 130);
    this.cameras.main.setZoom(1);
  }

  private setupAmbient(): void {
    this.time.addEvent({
      delay: 3200,
      loop: true,
      callback: () => {
        if (this.finished || !this.fightStarted) {
          return;
        }
        const bar = this.add.graphics();
        bar.setDepth(97);
        bar.fillStyle(Math.random() > 0.5 ? COLORS.warning : COLORS.neon, 0.22);
        bar.fillRect(
          Phaser.Math.Between(20, 1000),
          Phaser.Math.Between(170, 420),
          Phaser.Math.Between(70, 240),
          Phaser.Math.Between(2, 5),
        );
        this.tweens.add({ targets: bar, alpha: 0, duration: 160, onComplete: () => bar.destroy() });
      },
    });
  }

  private playIntro(): void {
    this.introActive = true;
    this.introEpoch += 1;
    const epoch = this.introEpoch;
    this.fightStarted = false;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setVisible(false);
    this.boss.setPresentationVisible(false);
    this.boss.setPosition(BOSS_HOVER_X, 720);
    this.cameras.main.stopFollow();
    this.cameras.main.zoomTo(1.16, 800, 'Sine.easeInOut');
    this.cameras.main.pan(600, 360, 800, 'Sine.easeInOut');

    const world = this.add.container(0, 0);
    world.setDepth(410);
    this.introWorld = world;

    const rope = this.add.graphics();
    rope.lineStyle(3, COLORS.coal, 0.85);
    rope.beginPath();
    rope.moveTo(40, 306);
    rope.lineTo(520, 324);
    rope.lineTo(1040, 286);
    rope.strokePath();
    rope.lineStyle(1, COLORS.paperDark, 0.65);
    rope.beginPath();
    rope.moveTo(40, 300);
    rope.lineTo(520, 318);
    rope.lineTo(1040, 280);
    rope.strokePath();
    rope.fillStyle(COLORS.warning, 0.9);
    rope.fillCircle(1040, 286, 7);
    world.add(rope);

    const cardboard = this.add.container(1010, 296);
    const cg = this.add.graphics();
    cg.fillStyle(COLORS.paper, 0.96);
    cg.fillRect(-100, -54, 200, 108);
    cg.lineStyle(3, COLORS.coal, 0.85);
    cg.strokeRect(-100, -54, 200, 108);
    cg.fillStyle(COLORS.rust, 0.85);
    cg.fillRect(-100, -54, 200, 8);
    cg.fillStyle(COLORS.coal, 0.25);
    cg.fillRect(-72, 22, 144, 3);
    cg.fillRect(-72, 32, 96, 3);
    cardboard.add(cg);
    const cardboardTitle = this.add.text(0, -20, STRINGS.act2.bossIntroTag, {
      fontFamily: FONTS.display,
      fontSize: '22px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    cardboardTitle.setOrigin(0.5);
    const cardboardSub = this.add.text(0, 14, '纸板替代 · 请稍候', {
      fontFamily: FONTS.mono,
      fontSize: '10px',
      color: CSS.rust,
    });
    cardboardSub.setOrigin(0.5);
    const cardboardTape = makeTape(this, 74, -46, 74, 16, COLORS.warning);
    cardboardTape.setRotation(-0.15);
    cardboard.add([cardboardTitle, cardboardSub, cardboardTape]);
    cardboard.setRotation(-0.04);
    world.add(cardboard);

    const drone = this.add.image(850, 190, TEX.drone);
    drone.setScale(1.6);
    world.add(drone);

    const skip = this.add.text(GAME_WIDTH / 2, 86, STRINGS.boss.cinematic.skip, {
      fontFamily: FONTS.mono,
      fontSize: '13px',
      color: CSS.paperDim,
      backgroundColor: CSS.coal,
      padding: { x: 12, y: 6 },
    });
    skip.setOrigin(0.5);
    skip.setScrollFactor(0);
    skip.setDepth(500);
    skip.setAlpha(0.85);
    const skipRoot = this.add.container(0, 0);
    skipRoot.setScrollFactor(0);
    skipRoot.setDepth(500);
    skipRoot.add(skip);
    this.introUi = skipRoot;

    const skipHandler = () => this.finishIntro(true);
    this.introSkipHandler = skipHandler;
    this.input.keyboard?.on('keydown-SPACE', skipHandler);
    this.input.on('pointerup', skipHandler);

    this.time.delayedCall(420, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      audio.play('droneFocus');
      this.tweens.add({
        targets: drone,
        x: 1032,
        y: 210,
        duration: 1000,
        ease: 'Sine.easeInOut',
      });
    });
    this.time.delayedCall(1320, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      audio.play('shutter');
      this.cameras.main.flash(90, 255, 247, 228, false);
      this.cameras.main.pan(820, 380, 760, 'Sine.easeInOut');
      audio.play('ropeTension');
    });
    const showCardboardLine = this.registry.get('act2CardboardLineSeen') !== true;
    this.time.delayedCall(1580, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      this.tweens.add({
        targets: cardboard,
        angle: 78,
        y: 520,
        alpha: showCardboardLine ? 0.82 : 0,
        duration: 620,
        ease: 'Cubic.easeIn',
      });
      this.boss.setPresentationVisible(true);
      this.tweens.add({
        targets: this.boss,
        y: BOSS_HOVER_Y,
        duration: 760,
        ease: 'Back.easeOut',
      });
    });
    if (showCardboardLine) {
      this.time.delayedCall(2320, () => {
        if (epoch !== this.introEpoch || !this.introActive) {
          return;
        }
        this.registry.set('act2CardboardLineSeen', true);
        const bubble = speechBubble(this, 756, 296, STRINGS.act2.bossCardboardLine, {
          maxWidth: 520,
          fontSize: 18,
          color: COLORS.neon,
          tail: 'right',
        });
        bubble.setDepth(420);
        bubble.setAlpha(0);
        this.tweens.add({ targets: bubble, alpha: 1, duration: 200, ease: 'Sine.easeOut' });
        this.tweens.add({
          targets: bubble,
          alpha: 0,
          delay: 1700,
          duration: 300,
          ease: 'Sine.easeIn',
          onComplete: () => bubble.destroy(true),
        });
        this.tweens.add({
          targets: cardboard,
          alpha: 0,
          delay: 1500,
          duration: 400,
          ease: 'Sine.easeIn',
        });
      });
    }
    this.time.delayedCall(2280, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      audio.play('stampThud');
      this.cameras.main.shake(160, 0.006);
      const stick = this.add.graphics();
      stick.lineStyle(4, COLORS.coal, 1);
      stick.lineBetween(0, 0, 0, -96);
      stick.lineStyle(3, COLORS.warning, 1);
      stick.lineBetween(0, -96, 0, -118);
      stick.fillStyle(COLORS.coal, 1);
      stick.fillRect(-16, -146, 32, 30);
      stick.fillStyle(COLORS.neon, 0.9);
      stick.fillRect(-12, -142, 24, 20);
      const stickRoot = this.add.container(this.boss.x + 54, this.boss.y - 18);
      stickRoot.add(stick);
      stickRoot.setRotation(-0.26);
      world.add(stickRoot);
      this.tweens.add({
        targets: stickRoot,
        rotation: 0.04,
        duration: 420,
        ease: 'Back.easeOut',
      });
    });
    this.time.delayedCall(3000, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      this.tweens.add({
        targets: drone,
        x: this.boss.x + 166,
        y: 286,
        duration: 620,
        ease: 'Sine.easeInOut',
      });
      audio.play('droneFocus');
      this.cameras.main.pan(930, 410, 700, 'Sine.easeInOut');
    });
    this.time.delayedCall(3560, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      audio.play('shutter');
      this.cameras.main.flash(120, 255, 247, 228, false);
      const nameplate = addHotTag(this, this.boss.x, this.boss.y - 196, STRINGS.act2.bossNameplate, COLORS.rust, -0.02);
      nameplate.setDepth(420);
      world.add(nameplate);
      this.tweens.add({
        targets: nameplate,
        scale: { from: 1.6, to: 1 },
        duration: 260,
        ease: 'Back.easeOut',
      });
    });
    this.time.delayedCall(4050, () => {
      if (epoch !== this.introEpoch || !this.introActive) {
        return;
      }
      this.finishIntro(false);
    });
  }

  private finishIntro(skipped: boolean): void {
    if (!this.introActive || this.finished) {
      return;
    }
    this.introActive = false;
    this.introEpoch += 1;
    this.registry.set('act2IntroSeen', true);
    if (this.introSkipHandler) {
      this.input.keyboard?.off('keydown-SPACE', this.introSkipHandler);
      this.input.off('pointerup', this.introSkipHandler);
      this.introSkipHandler = null;
    }
    this.tweens.killTweensOf(this.boss);
    this.boss.setPresentationVisible(true);
    this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
    this.boss.setAngle(0);
    this.introWorld?.destroy(true);
    this.introWorld = null;
    this.introUi?.destroy(true);
    this.introUi = null;
    this.cameras.main.zoomTo(1, 320, 'Sine.easeInOut');
    this.cameras.main.pan(GAME_WIDTH / 2, GAME_HEIGHT / 2, 320, 'Sine.easeInOut');
    this.input.keyboard?.resetKeys();
    this.time.delayedCall(100, () => {
      if (this.finished) {
        return;
      }
      this.hud.setVisible(true);
      if (skipped) {
        this.hud.toast('已跳过登场。', 'paper');
      }
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
      this.setupCamera();
      this.startFight();
    });
  }

  private startFight(): void {
    if (this.finished || this.fightStarted) {
      return;
    }
    this.fightStarted = true;
    this.parryUsedThisPhase = false;
    this.boss.setInvulnerable(0);
    const retryTake = this.retryTakePending;
    this.retryTakePending = false;
    this.nextAttackAt = this.time.now + (retryTake ? 2600 : 1100);
    this.nextSpecialAt = this.time.now + BOSS.firstSpecialDelayMs;
    if (retryTake) {
      this.time.delayedCall(260, () => {
        if (!this.finished && this.fightStarted) {
          this.showRetryTakeLine();
        }
      });
    } else {
      this.hud.toast('荒哥：镜头跟上，这段一次过。', 'neon');
    }
    this.time.delayedCall(retryTake ? 2300 : 650, () => {
      if (this.finished || !this.fightStarted) {
        return;
      }
      const warning = addHotTag(this, BOSS_HOVER_X - 70, 372, STRINGS.act2.bossFirstHint, COLORS.warning, -0.02);
      warning.setDepth(97);
      this.tweens.add({
        targets: warning,
        alpha: 0,
        delay: 1200,
        duration: 320,
        onComplete: () => warning.destroy(),
      });
    });
  }

  private showRetryTakeLine(): void {
    const bubble = speechBubble(this, 744, 250, STRINGS.act2.bossRetryTakeLine, {
      maxWidth: 560,
      fontSize: 18,
      color: COLORS.warning,
      tail: 'right',
    });
    bubble.setDepth(96);
    bubble.setAlpha(0);
    this.tweens.add({ targets: bubble, alpha: 1, duration: 180, ease: 'Sine.easeOut' });
    this.tweens.add({
      targets: bubble,
      alpha: 0,
      delay: 2000,
      duration: 320,
      ease: 'Sine.easeIn',
      onComplete: () => bubble.destroy(true),
    });

    const camera = this.add.container(1016, 404);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.95);
    g.fillRect(-18, -14, 36, 28);
    g.lineStyle(2, COLORS.warning, 0.9);
    g.strokeRect(-18, -14, 36, 28);
    g.fillStyle(COLORS.paper, 0.85);
    g.fillRect(-12, -8, 14, 10);
    g.fillStyle(COLORS.neon, 0.9);
    g.fillCircle(10, -3, 4);
    g.fillStyle(COLORS.coal, 0.95);
    g.fillRect(-5, 14, 10, 32);
    camera.add(g);
    camera.setDepth(96);
    camera.setRotation(-0.34);
    this.tweens.add({
      targets: camera,
      rotation: 0.03,
      duration: 460,
      ease: 'Back.easeOut',
      onComplete: () => {
        this.tweens.add({
          targets: camera,
          alpha: 0,
          delay: 1700,
          duration: 320,
          onComplete: () => camera.destroy(true),
        });
      },
    });
  }

  private makeBossHost(): {
    burstAt: (x: number, y: number, color: number, count: number) => void;
    floatText: (x: number, y: number, text: string, color?: number) => void;
    onPhaseReached: (phase: BossPhase) => void;
    onStaggered: () => void;
    onFakeVictory: () => void;
    onDefeated: () => void;
  } {
    return {
      burstAt: (x, y, color, count) => pixelBurst(this, x, y, color, count),
      floatText: (x, y, text, color) => addFloatingLine(this, x, y, text, color ?? COLORS.warning, 17),
      onPhaseReached: (phase) => this.handlePhaseReached(phase),
      onStaggered: () => {
        this.attackEpoch += 1;
        this.attackBusy = false;
        this.cleanupViewfinderAttack();
        this.boss.setVelocity(0, 0);
        this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
        this.nextAttackAt = this.time.now + 1100;
      },
      onFakeVictory: () => this.handleFakeVictory(),
      onDefeated: () => this.handleBossDefeated(),
    };
  }

  private performAttack(time: number): void {
    if (!this.fightStarted || this.finished) {
      return;
    }
    const phase = this.boss.getPhaseConfig();
    this.nextAttackAt = time + phase.attackIntervalMs;
    const pool = phase.attackPool.filter((attack) => attack !== this.lastAttack);
    const options = pool.length > 0 ? pool : phase.attackPool;
    const attack = options[Math.floor(Math.random() * options.length)] ?? 'viewfinder_net';
    this.lastAttack = attack;
    if (attack === 'viewfinder_net') {
      this.attackViewfinder();
    } else if (attack === 'gear_toss') {
      this.attackGearToss();
    } else if (attack === 'canopy_leak') {
      this.attackCanopyLeak();
    }
  }

  private attackViewfinder(): void {
    this.attackBusy = true;
    this.attackEpoch += 1;
    const epoch = this.attackEpoch;
    this.cleanupViewfinderAttack();
    const targetX = Phaser.Math.Clamp(this.player.x, 240, 1040);
    const frame = new Viewfinder(this, {
      x: targetX,
      y: 600,
      width: 190,
      height: 118,
      color: COLORS.warning,
      label: STRINGS.act2.bossViewLabel,
      depth: 70,
    });
    this.activeViewfinder = frame;
    const drone = this.add.image(this.boss.x - 40, 320, TEX.drone);
    drone.setDepth(72);
    drone.setScale(1.5);
    this.activeDrone = drone;
    this.tweens.add({
      targets: drone,
      x: targetX + 84,
      y: 318,
      angle: 4,
      duration: 520,
      ease: 'Sine.easeInOut',
    });
    audio.play('droneFocus');
    this.time.delayedCall(360, () => {
      if (epoch !== this.attackEpoch || this.finished) {
        return;
      }
      const duration = this.firstViewfinder ? 2100 : 1650;
      this.firstViewfinder = false;
      frame.close(duration, () => {
        if (epoch !== this.attackEpoch || this.finished) {
          return;
        }
        audio.play('shutter');
        this.cameras.main.flash(90, 255, 247, 228, false);
        this.time.delayedCall(120, () => {
          if (epoch !== this.attackEpoch || this.finished) {
            return;
          }
          this.dropNetAt(frame.getPosition().x, frame.getPosition().y);
          const caught = frame.contains(this.player.x, this.player.y);
          if (caught) {
            const actual = this.player.takeDamage(13, frame.getPosition().x);
            if (actual > 0) {
              this.cameras.main.shake(140, 0.009);
              addFloatingLine(this, this.player.x, this.player.y - 84, '被罩住了', COLORS.rust, 18);
            }
          } else {
            addFloatingLine(this, this.player.x, this.player.y - 84, '躲开镜头', COLORS.neon, 18);
          }
          this.time.delayedCall(680, () => {
            if (epoch !== this.attackEpoch) {
              return;
            }
            this.cleanupViewfinderAttack();
            this.attackBusy = false;
            this.nextAttackAt = Math.max(this.nextAttackAt, this.time.now + 700);
          });
        });
      });
    });
  }

  private attackGearToss(): void {
    this.attackBusy = true;
    this.attackEpoch += 1;
    const epoch = this.attackEpoch;
    this.hud.toast(STRINGS.act2.bossGearHint, 'paper');
    audio.play('ropeTension');
    this.tweens.add({
      targets: this.boss,
      angle: { from: 0, to: -7 },
      duration: 160,
      yoyo: true,
      repeat: 1,
      ease: 'Sine.easeInOut',
    });
    this.time.delayedCall(380, () => {
      if (epoch !== this.attackEpoch || this.finished || this.boss.isDead()) {
        return;
      }
      audio.play('gearToss');
      for (let i = 0; i < 3; i += 1) {
        const gear = this.bossProjectiles.create(this.boss.x - 20, this.boss.y - 18, TEX.gear) as Phaser.Physics.Arcade.Image;
        gear.setDepth(22);
        gear.setScale(0.9);
        const body = gear.body as Phaser.Physics.Arcade.Body;
        body.setAllowGravity(true);
        body.setSize(18, 18);
        const direction = this.player.x < this.boss.x ? -1 : 1;
        gear.setVelocity(direction * (240 + i * 55), -430 + i * 34);
        gear.setData('damage', 10);
        gear.setData('spin', (i % 2 === 0 ? 1 : -1) * Phaser.Math.Between(5, 9));
        gear.setData('expireAt', this.time.now + 2400);
      }
      this.time.delayedCall(700, () => {
        if (epoch !== this.attackEpoch) {
          return;
        }
        this.attackBusy = false;
        this.nextAttackAt = Math.max(this.nextAttackAt, this.time.now + 700);
      });
    });
  }

  private attackCanopyLeak(): void {
    this.attackBusy = true;
    this.attackEpoch += 1;
    const epoch = this.attackEpoch;
    this.hud.toast('雨棚漏水 · 离开警示圈', 'paper');
    audio.play('waterDrip');
    const targets = [-170, 0, 170].map((offset) => Phaser.Math.Clamp(this.player.x + offset, 120, 1160));
    targets.forEach((x, index) => {
      const warn = this.add.rectangle(x, 606, 56, 38, COLORS.warning, 0.24);
      warn.setStrokeStyle(2, COLORS.warning, 0.85);
      warn.setDepth(69);
      const stream = this.add.graphics();
      stream.setDepth(71);
      stream.lineStyle(7, COLORS.neon, 0.65);
      stream.lineBetween(x, 142, x, 592);
      stream.lineStyle(2, COLORS.paper, 0.7);
      stream.lineBetween(x - 8, 142, x - 8, 592);
      stream.setAlpha(0);
      this.time.delayedCall(560 + index * 90, () => {
        if (epoch !== this.attackEpoch || this.finished) {
          return;
        }
        audio.play('waterDrip');
        this.tweens.add({ targets: stream, alpha: 0.85, duration: 90, yoyo: true, hold: 260 });
        this.tweens.add({ targets: warn, alpha: 0, duration: 380 });
        if (Math.abs(this.player.x - x) < 34 && this.player.y > 470) {
          const actual = this.player.takeDamage(10, x);
          if (actual > 0) {
            this.cameras.main.shake(110, 0.007);
            addFloatingLine(this, this.player.x, this.player.y - 82, '漏水命中', COLORS.rust, 17);
          }
        }
      });
      this.time.delayedCall(1100 + index * 90, () => {
        warn.destroy();
        stream.destroy();
      });
    });
    this.time.delayedCall(1550, () => {
      if (epoch !== this.attackEpoch) {
        return;
      }
      this.attackBusy = false;
      this.nextAttackAt = Math.max(this.nextAttackAt, this.time.now + 700);
    });
  }

  private dropNetAt(x: number, y: number): void {
    if (this.activeNet) {
      this.activeNet.destroy(true);
      this.activeNet = null;
    }
    const net = this.add.container(x, y - 190);
    net.setDepth(74);
    const g = this.add.graphics();
    g.lineStyle(2, COLORS.paper, 0.9);
    g.strokeRect(-96, -62, 192, 124);
    for (let gx = -96; gx <= 96; gx += 24) {
      g.lineBetween(gx, -62, gx, 62);
    }
    for (let gy = -62; gy <= 62; gy += 24) {
      g.lineBetween(-96, gy, 96, gy);
    }
    g.fillStyle(COLORS.warning, 0.9);
    g.fillCircle(-96, -62, 4);
    g.fillCircle(96, -62, 4);
    g.fillCircle(-96, 62, 4);
    g.fillCircle(96, 62, 4);
    net.add(g);
    this.activeNet = net;
    audio.play('netDrop');
    this.tweens.add({
      targets: net,
      y,
      duration: 200,
      ease: 'Cubic.easeIn',
      onComplete: () => {
        this.cameras.main.shake(90, 0.004);
        pixelBurst(this, x, y, COLORS.warning, 6, 0.7);
        this.tweens.add({
          targets: net,
          alpha: 0,
          delay: 720,
          duration: 260,
          onComplete: () => {
            if (this.activeNet === net) {
              this.activeNet = null;
            }
            net.destroy(true);
          },
        });
      },
    });
  }

  private cleanupViewfinderAttack(): void {
    this.activeViewfinder?.destroy();
    this.activeViewfinder = null;
    this.activeDrone?.destroy();
    this.activeDrone = null;
    if (this.activeNet) {
      this.activeNet.destroy(true);
      this.activeNet = null;
    }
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

  private fireAllyShot(x: number, y: number): void {
    if (this.boss.isDead()) {
      return;
    }
    const bullet = this.bullets.create(x, y, TEX.bulletAlly) as Phaser.Physics.Arcade.Image;
    bullet.setDepth(22);
    const body = bullet.body as Phaser.Physics.Arcade.Body;
    body.setAllowGravity(false);
    body.setSize(10, 4);
    const angle = Math.atan2(this.boss.y - y, this.boss.x - x);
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
    if (this.boss.isDead() || this.finished) {
      return false;
    }
    if (this.ally && this.ally.active) {
      this.ally.destroy();
    }
    this.ally = new Ally(
      this,
      this.player,
      durationMs,
      () => !this.boss.isDead() && !this.finished,
      (x, y) => this.fireAllyShot(x, y),
    );
    return true;
  }

  private cleanupProjectiles(time: number): void {
    this.bullets.getChildren().forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (!bullet.active) {
        return;
      }
      const expire = Number(bullet.getData('expireAt') ?? 0);
      if (time > expire || bullet.x < -80 || bullet.x > GAME_WIDTH + 80 || bullet.y < -80 || bullet.y > GAME_HEIGHT + 80) {
        bullet.destroy();
      }
    });
    this.bossProjectiles.getChildren().forEach((child) => {
      const gear = child as Phaser.Physics.Arcade.Image;
      if (!gear.active) {
        return;
      }
      const expire = Number(gear.getData('expireAt') ?? 0);
      gear.setAngle(gear.angle + Number(gear.getData('spin') ?? 4));
      if (time > expire || gear.y > GAME_HEIGHT + 80) {
        gear.destroy();
      }
    });
  }

  private clearBossProjectiles(): void {
    this.bossProjectiles.getChildren().forEach((child) => {
      const gear = child as Phaser.Physics.Arcade.Image;
      if (gear.active) {
        pixelBurst(this, gear.x, gear.y, COLORS.warning, 2, 0.5);
        gear.destroy();
      }
    });
  }

  private spawnDashDust(x: number, y: number): void {
    const image = this.add.image(x, y, TEX.dust);
    image.setDepth(19);
    image.setTint(COLORS.neon);
    image.setAlpha(0.5);
    image.setScale(1.4);
    this.tweens.add({ targets: image, alpha: 0, scale: 0.4, duration: 220, onComplete: () => image.destroy() });
  }

  private handlePhaseReached(phase: BossPhase): void {
    if (this.finished) {
      return;
    }
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.cleanupViewfinderAttack();
    this.clearBossProjectiles();
    this.boss.setVelocity(0, 0);
    this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
    this.parryUsedThisPhase = false;
    this.boss.setInvulnerable(BOSS.phaseBannerMs + 300);
    this.nextAttackAt = this.time.now + 1700;
    this.nextSpecialAt = this.time.now + 1900;
    if (this.parryActive) {
      this.pendingPhase = phase;
      return;
    }
    this.showPhaseBanner(phase);
  }

  private showPhaseBanner(phase: BossPhase): void {
    if (this.finished) {
      return;
    }
    const root = this.add.container(GAME_WIDTH / 2, 300);
    root.setScrollFactor(0);
    root.setDepth(440);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.92);
    g.fillRect(-420, -74, 840, 148);
    g.lineStyle(3, COLORS.warning, 0.8);
    g.strokeRect(-420, -74, 840, 148);
    g.fillStyle(COLORS.rust, 0.9);
    g.fillRect(-420, -74, 8, 148);
    const stageNumber = this.boss.getTotalBars() > 1 ? this.boss.getBar() : phase.phase;
    const title = glitchText(
      this,
      0,
      -26,
      `${STRINGS.boss.phaseBannerPrefix} ${stageNumber} ${STRINGS.boss.phaseBannerSuffix} · ${phase.label}`,
      {
        fontFamily: FONTS.display,
        fontSize: '28px',
        color: CSS.paper,
        fontStyle: 'bold',
      },
    );
    const taunt = this.add.text(0, 26, this.pickTaunt(), {
      fontFamily: FONTS.body,
      fontSize: '15px',
      color: CSS.warning,
    });
    taunt.setOrigin(0.5);
    root.add([g, title, taunt]);
    audio.play('stagger');
    this.cameras.main.shake(180, 0.008);
    this.tweens.add({
      targets: root,
      alpha: 0,
      y: 280,
      delay: BOSS.phaseBannerMs - 260,
      duration: 300,
      onComplete: () => root.destroy(true),
    });
    pixelBurst(this, this.boss.x, this.boss.y, COLORS.warning, 16, 1.5);
  }

  private pickTaunt(): string {
    const taunts = this.boss.config.taunts;
    return taunts[Math.floor(Math.random() * taunts.length)] ?? '镜头跟上！';
  }

  private startParry(phase: BossPhase): void {
    if (this.finished || this.parryActive || this.parryUsedThisPhase || this.boss.isDead()) {
      return;
    }
    const special = phase.special;
    if (!special) {
      return;
    }
    this.parryActive = true;
    this.parryUsedThisPhase = true;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.cleanupViewfinderAttack();
    this.clearBossProjectiles();
    this.boss.setVelocity(0, 0);
    this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
    this.boss.setTint(COLORS.neon);
    this.pendingCardId = null;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setHint(null);
    const specialText = this.specialLabel(special);
    this.hud.toast(specialText, 'neon');
    const tag = addHotTag(this, this.boss.x, this.boss.y - 180, specialText, COLORS.rust, -0.02);
    tag.setDepth(97);
    this.tweens.add({ targets: tag, alpha: 0, delay: 1300, duration: 380, onComplete: () => tag.destroy() });
    audio.play('stagger');
    this.specialEpoch += 1;
    const epoch = this.specialEpoch;
    this.buildSpecialDim();
    if (special === 'road_sign_drag') {
      this.playRoadSignSpecial(epoch, phase);
    } else if (special === 'link_hook') {
      this.boss.setInvulnerable(2600);
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
      this.playLinkHookSpecial(epoch, phase);
    } else {
      this.playCanopyRainSpecial(epoch, phase);
    }
  }

  private specialLabel(special: string | undefined): string {
    if (special === 'road_sign_drag') {
      return STRINGS.act2.specialWangming;
    }
    if (special === 'link_hook') {
      return STRINGS.act2.specialLink;
    }
    return STRINGS.act2.specialHaoshi;
  }

  private buildSpecialDim(): void {
    this.specialDim?.destroy();
    this.specialDim = null;
    this.specialProps?.destroy(true);
    this.specialProps = null;
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.coal, 0.48);
    dim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    dim.setScrollFactor(0);
    dim.setDepth(50);
    this.specialDim = dim;
    const props = this.add.container(0, 0);
    props.setDepth(60);
    this.specialProps = props;
  }

  private playRoadSignSpecial(epoch: number, phase: BossPhase): void {
    const props = this.specialProps;
    if (!props) {
      return;
    }
    const rope = this.add.graphics();
    rope.lineStyle(3, COLORS.coal, 0.85);
    rope.beginPath();
    rope.moveTo(-20, 338);
    rope.lineTo(620, 316);
    rope.lineTo(1290, 292);
    rope.strokePath();
    rope.lineStyle(1, COLORS.warning, 0.8);
    rope.beginPath();
    rope.moveTo(-20, 332);
    rope.lineTo(620, 310);
    rope.lineTo(1290, 286);
    rope.strokePath();
    rope.fillStyle(COLORS.warning, 0.9);
    rope.fillCircle(620, 316, 6);
    const sign = this.add.container(1330, 424);
    const sg = this.add.graphics();
    sg.fillStyle(COLORS.paper, 0.96);
    sg.fillRect(-86, -44, 172, 88);
    sg.lineStyle(3, COLORS.coal, 0.85);
    sg.strokeRect(-86, -44, 172, 88);
    sg.fillStyle(COLORS.rust, 0.9);
    sg.fillRect(-86, -44, 172, 8);
    sg.fillStyle(COLORS.coal, 0.22);
    sg.fillRect(-60, 16, 120, 3);
    sign.add(sg);
    const signText = this.add.text(0, 0, '唯一退路', {
      fontFamily: FONTS.display,
      fontSize: '25px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    signText.setOrigin(0.5);
    sign.add(signText);
    const drone = this.add.image(1110, 222, TEX.drone);
    drone.setScale(1.7);
    const cable = this.add.graphics();
    cable.lineStyle(2, COLORS.warning, 0.75);
    cable.lineBetween(1110, 232, 1290, 392);
    props.add([rope, sign, drone, cable]);
    audio.play('ropeTension');
    this.tweens.add({
      targets: sign,
      x: 540,
      angle: -0.06,
      duration: 1500,
      ease: 'Sine.easeInOut',
      onUpdate: () => {
        if (Math.random() < 0.12) {
          pixelBurst(this, sign.x - 60, 620, COLORS.rust, 2, 0.5);
        }
      },
    });
    this.tweens.add({
      targets: drone,
      x: 990,
      y: 270,
      duration: 1500,
      ease: 'Sine.easeInOut',
    });
    this.time.delayedCall(420, () => {
      if (epoch === this.specialEpoch) {
        audio.play('signScrape');
      }
    });
    this.time.delayedCall(1050, () => {
      if (epoch === this.specialEpoch) {
        audio.play('signScrape');
      }
    });
    this.time.delayedCall(1850, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      this.openParryQuiz(phase);
    });
  }

  /**
   * 第二管血开场：无人机重新链接，挂钩先追踪、锁定，再拖拽。
   * 追踪阶段交给玩家移动/冲刺躲开；随后仍打开两秒认梗弹反，答对才能把钩子抢回来。
   */
  private playLinkHookSpecial(epoch: number, phase: BossPhase): void {
    const props = this.specialProps;
    if (!props) {
      return;
    }
    const stick = this.add.container(this.boss.x + 26, this.boss.y - 58);
    const sg = this.add.graphics();
    sg.lineStyle(4, COLORS.paper, 0.9);
    sg.lineBetween(0, 0, 38, -92);
    sg.fillStyle(COLORS.coal, 1);
    sg.fillRect(31, -118, 28, 42);
    sg.fillStyle(COLORS.rust, 0.85);
    sg.fillRect(35, -112, 20, 30);
    sg.fillStyle(COLORS.paper, 0.8);
    sg.fillRect(38, -108, 14, 3);
    stick.add(sg);
    stick.setAngle(-18);
    props.add(stick);
    audio.play('droneFocus');
    addFloatingLine(this, this.boss.x, this.boss.y - 176, STRINGS.act2.bossLinkLine, COLORS.warning, 18, 1800);

    const drone = this.add.image(this.player.x, 144, TEX.drone);
    drone.setScale(1.45);
    drone.setTint(COLORS.rust);
    props.add(drone);
    const linkTag = addHotTag(this, this.player.x, 112, STRINGS.act2.bossLinkLinking, COLORS.warning, -0.02);
    linkTag.setScale(0.82);
    props.add(linkTag);
    const rope = this.add.graphics();
    props.add(rope);
    const hook = this.add.container(this.player.x, 214);
    const hg = this.add.graphics();
    hg.lineStyle(3, COLORS.paperDim, 0.95);
    hg.lineBetween(0, -38, 0, 4);
    hg.lineStyle(7, COLORS.coal, 1);
    hg.lineBetween(0, 0, 0, 20);
    hg.lineStyle(4, COLORS.warning, 1);
    hg.lineBetween(-4, 16, -24, -4);
    hg.lineBetween(4, 16, 24, -4);
    hg.lineStyle(2, COLORS.paper, 0.8);
    hg.lineBetween(-2, 18, -21, 0);
    hg.lineBetween(2, 18, 21, 0);
    hook.add(hg);
    props.add(hook);
    const frame = this.add.graphics();
    props.add(frame);
    const paintFrame = (x: number, y: number): void => {
      frame.clear();
      frame.lineStyle(2, COLORS.rust, 0.75);
      const w = 92;
      const h = 148;
      frame.lineBetween(x - w / 2, y - h / 2, x - w / 2 + 22, y - h / 2);
      frame.lineBetween(x - w / 2, y - h / 2, x - w / 2, y - h / 2 + 22);
      frame.lineBetween(x + w / 2, y - h / 2, x + w / 2 - 22, y - h / 2);
      frame.lineBetween(x + w / 2, y - h / 2, x + w / 2, y - h / 2 + 22);
      frame.lineBetween(x - w / 2, y + h / 2, x - w / 2 + 22, y + h / 2);
      frame.lineBetween(x - w / 2, y + h / 2, x - w / 2, y + h / 2 - 22);
      frame.lineBetween(x + w / 2, y + h / 2, x + w / 2 - 22, y + h / 2);
      frame.lineBetween(x + w / 2, y + h / 2, x + w / 2, y + h / 2 - 22);
    };
    paintFrame(this.player.x, this.player.y);
    audio.play('ropeTension');
    let locked = false;
    let lockX = this.player.x;
    let lockY = this.player.y;
    let tracking: Phaser.Time.TimerEvent | null = null;
    tracking = this.time.addEvent({
      delay: 28,
      loop: true,
      callback: () => {
        if (epoch !== this.specialEpoch || this.finished || locked) {
          return;
        }
        lockX = this.player.x;
        lockY = this.player.y;
        drone.setPosition(lockX, 144);
        linkTag.setPosition(lockX, 112);
        hook.setPosition(lockX, 214);
        rope.clear();
        rope.lineStyle(2, COLORS.warning, 0.72);
        rope.lineBetween(lockX, 160, lockX, 214);
        paintFrame(lockX, lockY);
      },
    });
    this.time.delayedCall(980, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      locked = true;
      tracking?.remove(false);
      tracking = null;
      lockX = this.player.x;
      lockY = this.player.y;
      paintFrame(lockX, lockY);
      linkTag.destroy();
      const lockNote = addHotTag(this, lockX, lockY - 126, STRINGS.act2.bossLinkLock, COLORS.rust, 0.02);
      lockNote.setScale(0.82);
      props.add(lockNote);
      this.tweens.add({ targets: lockNote, alpha: 0, delay: 600, duration: 260, onComplete: () => lockNote.destroy() });
      audio.play('ropeTension');
      this.tweens.add({
        targets: hook,
        y: lockY - 18,
        duration: 300,
        ease: 'Cubic.easeIn',
        onComplete: () => {
          audio.play('canClink');
          hook.setAngle(0.12);
        },
      });
    });
    this.time.delayedCall(1450, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      const caught = Math.abs(this.player.x - lockX) < 92;
      if (caught) {
        this.player.takeDamage(18, this.boss.x);
        this.cameras.main.shake(150, 0.008);
        pixelBurst(this, this.player.x, this.player.y - 30, COLORS.rust, 9, 1);
        this.hud.toast(STRINGS.act2.bossLinkHit, 'rust');
        this.tweens.add({ targets: hook, x: this.boss.x + 96, duration: 280, ease: 'Cubic.easeIn' });
      } else {
        addFloatingLine(this, this.player.x, this.player.y - 108, STRINGS.act2.bossLinkMiss, COLORS.neon, 16, 900);
      }
    });
    this.time.delayedCall(1620, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      const back = this.add.container(352, 244);
      back.setAngle(-0.03);
      const bg = this.add.graphics();
      bg.fillStyle(COLORS.paper, 0.94);
      bg.fillRect(-92, -42, 184, 84);
      bg.lineStyle(2, COLORS.coal, 0.85);
      bg.strokeRect(-92, -42, 184, 84);
      bg.fillStyle(COLORS.rust, 0.9);
      bg.fillRect(-92, -42, 184, 10);
      bg.lineStyle(2, COLORS.rust, 0.7);
      bg.lineBetween(-62, 20, 64, 12);
      bg.lineBetween(-54, 28, 58, 21);
      const label = this.add.text(0, -12, '唯一退路', {
        fontFamily: FONTS.display,
        fontSize: '18px',
        color: CSS.coal,
        fontStyle: 'bold',
      });
      label.setOrigin(0.5);
      const drag = this.add.text(0, 22, '亡命天涯', {
        fontFamily: FONTS.display,
        fontSize: '16px',
        color: CSS.rust,
        fontStyle: 'bold',
      });
      drag.setOrigin(0.5);
      drag.setAlpha(0.86);
      back.add([bg, label, drag]);
      props.add(back);
      audio.play('signScrape');
      addFloatingLine(this, 352, 336, '回放 · 钩头记录', COLORS.warning, 14, 1500);
    });
    this.time.delayedCall(2250, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      tracking?.remove(false);
      tracking = null;
      this.player.setControlEnabled(false);
      this.touch?.setEnabled(false);
      this.openParryQuiz(phase);
    });
  }

  private playCanopyRainSpecial(epoch: number, phase: BossPhase): void {
    const props = this.specialProps;
    if (!props) {
      return;
    }
    const canopy = this.add.graphics();
    canopy.fillStyle(0x4b5642, 0.92);
    canopy.fillRect(-190, -18, 380, 26);
    canopy.fillStyle(0x59614b, 0.95);
    canopy.fillRect(-190, -18, 380, 6);
    canopy.lineStyle(2, COLORS.coal, 0.75);
    canopy.strokeRect(-190, -18, 380, 26);
    canopy.fillStyle(COLORS.coal, 0.4);
    canopy.fillRect(64, -16, 34, 20);
    const canopyRoot = this.add.container(this.boss.x, 150);
    canopyRoot.add(canopy);
    const bucket = this.add.container(this.boss.x + 18, 222);
    const bg = this.add.graphics();
    bg.fillStyle(0x5a4d3a, 1);
    bg.fillRect(-32, -34, 64, 60);
    bg.lineStyle(2, COLORS.coal, 0.8);
    bg.strokeRect(-32, -34, 64, 60);
    bg.fillStyle(COLORS.neon, 0.55);
    bg.fillRect(-26, -14, 52, 34);
    bucket.add(bg);
    const bucketLabel = this.add.text(0, 4, '满', {
      fontFamily: FONTS.mono,
      fontSize: '11px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    bucketLabel.setOrigin(0.5);
    bucket.add(bucketLabel);
    const rope = this.add.graphics();
    rope.lineStyle(2, COLORS.coal, 0.8);
    rope.lineBetween(this.boss.x + 100, 80, this.boss.x + 100, 190);
    rope.lineBetween(this.boss.x + 100, 190, this.boss.x + 34, 190);
    const sign = this.add.container(this.boss.x - 110, 300);
    const sg = this.add.graphics();
    sg.fillStyle(COLORS.paper, 0.95);
    sg.fillRect(-88, -36, 176, 72);
    sg.lineStyle(2, COLORS.coal, 0.8);
    sg.strokeRect(-88, -36, 176, 72);
    sg.fillStyle(COLORS.rust, 0.85);
    sg.fillRect(-88, -36, 176, 6);
    sign.add(sg);
    const signText = this.add.text(0, 2, '这是好事呀', {
      fontFamily: FONTS.display,
      fontSize: '20px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    signText.setOrigin(0.5);
    sign.add(signText);
    props.add([canopyRoot, bucket, rope, sign]);
    audio.play('waterDrip');
    for (let i = 0; i < 12; i += 1) {
      const drop = this.add.image(this.boss.x - 60 + (i % 4) * 34, 166, TEX.spark);
      drop.setTint(COLORS.neon);
      drop.setDepth(61);
      drop.setScale(0.35, 0.8);
      props.add(drop);
      this.tweens.add({
        targets: drop,
        y: 260,
        alpha: 0,
        duration: 620,
        delay: i * 80,
        repeat: 1,
        onRepeat: () => {
          drop.setPosition(this.boss.x - 60 + (i % 4) * 34, 166);
          drop.setAlpha(0.75);
        },
      });
    }
    this.tweens.add({
      targets: bucket,
      angle: { from: -4, to: 5 },
      duration: 680,
      yoyo: true,
      repeat: 1,
      ease: 'Sine.easeInOut',
    });
    this.time.delayedCall(780, () => {
      if (epoch === this.specialEpoch) {
        audio.play('ropeTension');
        this.cameras.main.shake(140, 0.006);
      }
    });
    this.time.delayedCall(1850, () => {
      if (epoch !== this.specialEpoch || this.finished) {
        return;
      }
      this.openParryQuiz(phase);
    });
  }

  private openParryQuiz(phase: BossPhase): void {
    this.boss.setInvulnerable(0);
    this.clearPlayerBullets();
    this.hud.setBossVisible(false);
    const prepared = this.quizSystem.prepareParry(phase.parryQuestionId);
    this.quizOverlay = new QuizOverlay(this, {
      mode: 'parry',
      prepared,
      windowMs: QUIZ.parryWindowMs,
      onResolve: (result) => {
        if (this.finished) {
          return;
        }
        if (result.correct) {
          this.run.stats.correct += 1;
          this.run.stats.parries += 1;
          const memeResult = this.meme.addCorrect(MEME.bossCorrect);
          if (memeResult.burstStarted) {
            audio.play('burst');
            this.hud.toast(STRINGS.toasts.burst, 'neon');
          }
          this.pendingCardId = prepared.question.cardId;
          this.playSpecialSuccessFx(phase.special ?? null);
          const reflect = phase.reflectDamage ?? BOSS.reflectDamage;
          this.boss.takeDamage(reflect);
          if (this.boss.isAwaitingSecondBar()) {
            this.pendingFakeVictory = true;
          } else if (!this.finished && !this.boss.isDead()) {
            this.boss.setStagger(phase.staggerMs + (phase.bar === 2 && phase.phase === 3 ? 1100 : 0));
            this.clearBossProjectiles();
            this.cameras.main.flash(220, 255, 247, 228, false);
            this.cameras.main.shake(230, 0.016);
            this.physics.world.pause();
            this.time.delayedCall(COMBAT.hitstopHeavyMs, () => this.physics.world.resume());
            damagePopup(this, this.boss.x, this.boss.y - 90, `-${reflect}`, COLORS.neon, 36);
            this.spawnParryBurst();
            this.hud.toast(STRINGS.quiz.parrySuccess, 'neon');
          }
        } else {
          if (result.timedOut) {
            this.run.stats.timeouts += 1;
          } else {
            this.run.stats.wrong += 1;
          }
          this.meme.registerWrong();
          this.pendingReason = STRINGS.act2.deathReason;
          const actual = this.player.takeDamage(BOSS.quizFailDamage, this.boss.x, true);
          if (actual > 0) {
            this.cameras.main.shake(160, 0.01);
          }
          this.hud.toast(STRINGS.quiz.parryFail, 'rust');
        }
      },
      onClose: () => {
        this.quizOverlay = null;
        this.parryActive = false;
        this.clearSpecialStage();
        if (this.finished) {
          return;
        }
        if (this.pendingFakeVictory) {
          this.pendingFakeVictory = false;
          if (this.pendingCardId) {
            this.cards.acquire(this.pendingCardId);
            this.pendingCardId = null;
          }
          this.playFakeVictory();
          return;
        }
        this.hud.setBossVisible(true);
        this.player.setControlEnabled(true);
        this.touch?.setEnabled(true);
        if (!this.boss.isStaggered(this.time.now)) {
          this.boss.clearTint();
        }
        this.boss.setVelocity(0, 0);
        const advancedPhase = this.pendingPhase;
        this.pendingPhase = null;
        this.nextSpecialAt =
          this.time.now + (advancedPhase ? 1200 : BOSS.specialCooldownMs);
        this.nextAttackAt = this.time.now + 1000;
        if (this.pendingCardId) {
          this.cards.acquire(this.pendingCardId);
          this.pendingCardId = null;
        }
        if (advancedPhase) {
          this.showPhaseBanner(advancedPhase);
        }
      },
    });
  }

  private playSpecialSuccessFx(special: string | null): void {
    if (special === 'link_hook') {
      const tail = this.add.graphics();
      tail.setDepth(99);
      const curve = new Phaser.Curves.QuadraticBezier(
        new Phaser.Math.Vector2(this.player.x + 24, this.player.y - 8),
        new Phaser.Math.Vector2(this.player.x + 120, this.player.y - 190),
        new Phaser.Math.Vector2(this.boss.x + 24, this.boss.y - 74),
      );
      const points = curve.getPoints(18);
      tail.lineStyle(8, COLORS.paper, 0.95);
      tail.strokePoints(points);
      tail.lineStyle(3, COLORS.rust, 0.9);
      tail.strokePoints(points);
      tail.fillStyle(COLORS.warning, 1);
      tail.fillCircle(this.boss.x + 24, this.boss.y - 74, 7);
      audio.play('canClink');
      addFloatingLine(this, this.boss.x + 24, this.boss.y - 116, STRINGS.act2.bossLinkHook, COLORS.neon, 20, 1000);
      this.tweens.add({ targets: tail, alpha: 0, delay: 900, duration: 320, onComplete: () => tail.destroy() });

      const stick = this.add.container(this.boss.x + 26, this.boss.y - 58);
      stick.setDepth(97);
      const sg = this.add.graphics();
      sg.lineStyle(4, COLORS.paper, 0.95);
      sg.lineBetween(0, 0, 0, -38);
      sg.fillStyle(COLORS.warning, 0.9);
      sg.fillRect(-7, -41, 14, 5);
      sg.lineStyle(4, COLORS.paper, 0.95);
      sg.lineBetween(0, -44, 0, -76);
      sg.fillStyle(COLORS.warning, 0.9);
      sg.fillRect(-7, -79, 14, 5);
      sg.lineStyle(4, COLORS.paper, 0.95);
      sg.lineBetween(0, -82, 0, -112);
      sg.fillStyle(COLORS.coal, 1);
      sg.fillRect(-12, -140, 26, 38);
      sg.fillStyle(COLORS.neon, 0.6);
      sg.fillRect(-8, -134, 18, 24);
      stick.add(sg);
      this.tweens.add({
        targets: stick,
        scaleY: 1.45,
        y: this.boss.y - 98,
        duration: 520,
        delay: 480,
        ease: 'Back.easeOut',
      });
      this.time.delayedCall(3400, () => stick.destroy(true));
      this.time.delayedCall(920, () => {
        audio.play('ropeTension');
        const note = addHotTag(this, this.boss.x + 110, this.boss.y - 112, STRINGS.act2.bossStickStretch, COLORS.warning, 0.02);
        note.setDepth(99);
        this.tweens.add({ targets: note, alpha: 0, delay: 1200, duration: 300, onComplete: () => note.destroy() });
      });

      this.time.delayedCall(1500, () => {
        if (this.finished) {
          return;
        }
        const eye = this.add.container(GAME_WIDTH / 2, 220);
        eye.setDepth(99);
        eye.setScrollFactor(0);
        const eg = this.add.graphics();
        eg.fillStyle(COLORS.coal, 0.96);
        eg.fillRect(-170, -62, 340, 124);
        eg.lineStyle(2, COLORS.rust, 0.9);
        eg.strokeRect(-170, -62, 340, 124);
        eg.fillStyle(COLORS.rust, 0.95);
        eg.fillCircle(-144, -44, 6);
        eg.fillStyle(COLORS.paper, 0.95);
        eg.fillEllipse(0, 6, 150, 72);
        eg.fillStyle(COLORS.coal, 1);
        eg.fillCircle(14, 6, 22);
        eg.fillStyle(COLORS.warning, 0.9);
        eg.fillCircle(18, 0, 6);
        const eyeLabel = this.add.text(0, 48, '直播画面 · 只剩一只眼', {
          fontFamily: FONTS.mono,
          fontSize: '10px',
          color: CSS.paperDim,
        });
        eyeLabel.setOrigin(0.5);
        eye.add([eg, eyeLabel]);
        audio.play('stagger');
        this.tweens.add({ targets: eye, alpha: 0, delay: 1700, duration: 420, onComplete: () => eye.destroy(true) });
        this.time.delayedCall(320, () => {
          if (this.finished) {
            return;
          }
          addFloatingLine(this, this.boss.x, this.boss.y - 168, STRINGS.act2.bossAiya, COLORS.paper, 24, 1600);
        });
      });
      return;
    }
    if (special === 'road_sign_drag') {
      const rope = this.add.graphics();
      rope.setDepth(95);
      rope.lineStyle(3, COLORS.warning, 0.9);
      rope.lineBetween(this.boss.x + 42, this.boss.y - 86, 1180, 230);
      rope.lineStyle(1, COLORS.paper, 0.7);
      rope.lineBetween(this.boss.x + 42, this.boss.y - 82, 1180, 226);
      audio.play('ropeTension');
      const gear = this.add.image(this.boss.x + 18, this.boss.y - 50, TEX.gear);
      gear.setDepth(96);
      gear.setTint(COLORS.warning);
      this.tweens.add({
        targets: gear,
        x: 1210,
        y: 232,
        angle: 520,
        duration: 900,
        ease: 'Cubic.easeIn',
        onComplete: () => gear.destroy(),
      });
      const note = addHotTag(this, this.boss.x - 40, this.boss.y - 150, '自拍杆被缆绳挂住', COLORS.neon, 0.02);
      note.setDepth(97);
      this.tweens.add({ targets: note, alpha: 0, delay: 1200, duration: 340, onComplete: () => note.destroy() });
      this.tweens.add({ targets: rope, alpha: 0, delay: 1000, duration: 300, onComplete: () => rope.destroy() });
    } else if (special === 'canopy_rain') {
      const tarp = this.add.container(this.boss.x, 160);
      tarp.setDepth(95);
      const g = this.add.graphics();
      g.fillStyle(0x4b5642, 0.92);
      g.fillPoints(
        [
          new Phaser.Geom.Point(-180, -20),
          new Phaser.Geom.Point(150, -42),
          new Phaser.Geom.Point(196, 16),
          new Phaser.Geom.Point(120, 4),
          new Phaser.Geom.Point(58, 48),
          new Phaser.Geom.Point(4, 8),
          new Phaser.Geom.Point(-62, 30),
          new Phaser.Geom.Point(-130, -2),
        ],
        true,
      );
      g.lineStyle(2, COLORS.paper, 0.3);
      g.strokePoints(
        [
          new Phaser.Geom.Point(-180, -20),
          new Phaser.Geom.Point(150, -42),
          new Phaser.Geom.Point(196, 16),
          new Phaser.Geom.Point(120, 4),
          new Phaser.Geom.Point(58, 48),
          new Phaser.Geom.Point(4, 8),
          new Phaser.Geom.Point(-62, 30),
          new Phaser.Geom.Point(-130, -2),
        ],
        true,
      );
      tarp.add(g);
      const label = this.add.text(0, -52, '雨棚兜住了荒哥', {
        fontFamily: FONTS.mono,
        fontSize: '12px',
        color: CSS.paper,
        fontStyle: 'bold',
        backgroundColor: CSS.rust,
        padding: { x: 8, y: 3 },
      });
      label.setOrigin(0.5);
      tarp.add(label);
      audio.play('netDrop');
      audio.play('stampThud');
      this.tweens.add({
        targets: tarp,
        y: this.boss.y - 60,
        angle: 4,
        duration: 520,
        ease: 'Cubic.easeIn',
        onComplete: () => {
          pixelBurst(this, this.boss.x, this.boss.y - 40, COLORS.neon, 12, 1.3);
          this.cameras.main.shake(200, 0.01);
          this.tweens.add({ targets: tarp, alpha: 0, delay: 1500, duration: 500, onComplete: () => tarp.destroy(true) });
        },
      });
    }
  }

  private spawnParryBurst(): void {
    for (let i = 0; i < 3; i += 1) {
      pixelBurst(
        this,
        this.boss.x + Phaser.Math.Between(-60, 60),
        this.boss.y + Phaser.Math.Between(-80, 60),
        i % 2 === 0 ? COLORS.neon : COLORS.warning,
        12,
        1.4,
      );
    }
    const mark = stamp(this, this.boss.x, this.boss.y - 160, '接住了', {
      color: COLORS.neon,
      fontSize: 24,
      angle: -0.08,
      alpha: 0.9,
    });
    mark.setDepth(98);
    this.tweens.add({ targets: mark, alpha: 0, y: mark.y - 30, delay: 900, duration: 300, onComplete: () => mark.destroy(true) });
  }

  private clearSpecialStage(): void {
    this.specialEpoch += 1;
    this.specialDim?.destroy();
    this.specialDim = null;
    this.specialProps?.destroy(true);
    this.specialProps = null;
  }

  private handleFakeVictory(): void {
    if (this.fakeVictoryDone || this.finished) {
      return;
    }
    if (this.quizOverlay) {
      this.pendingFakeVictory = true;
      return;
    }
    this.playFakeVictory();
  }

  /** 第一管血打空：只演一段假胜利，不结算、不存档、不掉落。 */
  private playFakeVictory(): void {
    if (this.fakeVictoryDone || this.finished) {
      return;
    }
    this.fakeVictoryDone = true;
    this.fakeVictoryActive = true;
    this.pendingFakeVictory = false;
    // 第二管必须独立于演出特效启动，避免某段文字/特效异常把整场卡死。
    this.time.delayedCall(1940, () => this.beginSecondBar());
    this.fightStarted = false;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.clearBossProjectiles();
    this.clearPlayerBullets();
    this.cleanupViewfinderAttack();
    this.specialEpoch += 1;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setHint(null);
    this.hud.setBossVisible(false);
    this.boss.setVelocity(0, 0);
    this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
    this.boss.setInvulnerable(60000);
    this.boss.clearTint();
    audio.setMusic('none');
    audio.play('stagger');
    this.cameras.main.shake(240, 0.01);
    this.cameras.main.flash(160, 255, 247, 228, false);

    addFloatingLine(
      this,
      this.boss.x - 20,
      this.boss.y - 150,
      STRINGS.act2.fakeVictoryDown,
      COLORS.paperDim,
      16,
      1800,
    );

    const stick = this.add.container(this.boss.x + 34, this.boss.y - 84);
    stick.setDepth(150);
    const sg = this.add.graphics();
    sg.lineStyle(4, COLORS.paper, 0.9);
    sg.lineBetween(0, 0, 40, -86);
    sg.fillStyle(COLORS.coal, 1);
    sg.fillRect(34, -110, 26, 38);
    sg.fillStyle(COLORS.neon, 0.7);
    sg.fillRect(38, -104, 18, 24);
    stick.add(sg);
    this.tweens.add({ targets: stick, angle: 32, x: '+=18', y: '+=42', duration: 620, ease: 'Sine.easeIn' });

    this.tweens.add({
      targets: this.boss,
      angle: 12,
      y: BOSS_HOVER_Y + 28,
      alpha: 0.86,
      duration: 620,
      ease: 'Sine.easeInOut',
    });

    this.time.delayedCall(860, () => {
      if (this.finished || !this.fakeVictoryActive) {
        return;
      }
      const drone = this.add.image(GAME_WIDTH - 118, 96, TEX.drone);
      drone.setDepth(446);
      drone.setScrollFactor(0);
      drone.setTint(COLORS.rust);
      drone.setScale(1.25);
      const red = this.add.circle(GAME_WIDTH - 118, 112, 6, COLORS.rust, 1);
      red.setDepth(447);
      red.setScrollFactor(0);
      this.tweens.add({ targets: red, alpha: 0.25, duration: 160, yoyo: true, repeat: 2 });
      audio.play('droneFocus');
      addFloatingLine(this, GAME_WIDTH - 190, 152, STRINGS.act2.fakeVictoryDrone, COLORS.rust, 14, 1500);
      this.time.delayedCall(420, () => {
        audio.play('shutter');
        drone.destroy();
        red.destroy();
      });
    });

    this.time.delayedCall(1320, () => {
      if (this.finished || !this.fakeVictoryActive) {
        return;
      }
      this.boss.clearTint();
      const lever = this.add.container(this.boss.x + 92, this.boss.y - 16);
      lever.setDepth(150);
      const lg = this.add.graphics();
      lg.fillStyle(COLORS.coal, 0.95);
      lg.fillRect(-26, 0, 56, 18);
      lg.lineStyle(5, COLORS.warning, 1);
      lg.lineBetween(0, 0, 10, -44);
      lg.fillStyle(COLORS.rust, 1);
      lg.fillCircle(10, -46, 8);
      lever.add(lg);
      lever.setAngle(-28);
      this.fakeVictoryLever = lever;
      this.tweens.add({ targets: lever, angle: 28, duration: 180, ease: 'Cubic.easeOut' });
      audio.play('stampThud');
      this.cameras.main.shake(160, 0.01);
      const leverage = glitchText(this, GAME_WIDTH / 2, 214, STRINGS.act2.fakeVictoryLeverage, {
        fontFamily: FONTS.display,
        fontSize: '42px',
        color: CSS.paper,
        fontStyle: 'bold',
        stroke: CSS.coal,
        strokeThickness: 8,
      });
      leverage.setDepth(451);
      leverage.setScrollFactor(0);
      this.tweens.add({ targets: leverage, alpha: 0, delay: 900, duration: 320, onComplete: () => leverage.destroy() });
    });
  }

  private beginSecondBar(): void {
    if (this.finished || !this.fakeVictoryDone || !this.fakeVictoryActive) {
      return;
    }
    const lever = this.fakeVictoryLever;
    this.fakeVictoryLever = null;
    this.boss.startSecondBar();
    this.boss.setPosition(BOSS_HOVER_X, BOSS_HOVER_Y);
    this.boss.setAlpha(1);
    const phase = this.boss.getPhaseConfig();
    this.hud.setBossVisible(true);
    this.hud.updateBoss(
      this.boss.config.name,
      this.boss.config.title,
      this.boss.getHp(),
      this.boss.getMaxHp(),
      this.boss.getPhaseNumber(),
      this.boss.getMaxPhases(),
      this.boss.getBar(),
      this.boss.getTotalBars(),
    );
    this.showLeverageTag();
    this.showPhaseBanner(phase);
    audio.play('stampThud');
    this.cameras.main.shake(120, 0.008);
    this.parryUsedThisPhase = false;
    this.attackBusy = false;
    this.nextAttackAt = this.time.now + 4600;
    this.nextSpecialAt = this.time.now + 2600;
    this.fakeVictoryActive = false;
    this.fightStarted = true;
    audio.setMusic('boss');
    this.time.delayedCall(450, () => {
      if (this.finished || this.fakeVictoryActive) {
        return;
      }
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
      lever?.destroy(true);
    });
  }

  private showLeverageTag(): void {
    const panel = this.add.container(GAME_WIDTH - 240, 132);
    panel.setDepth(448);
    panel.setScrollFactor(0);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.9);
    g.fillRect(-150, -42, 300, 84);
    g.lineStyle(2, COLORS.rust, 0.9);
    g.strokeRect(-150, -42, 300, 84);
    g.fillStyle(COLORS.warning, 0.9);
    g.fillRect(-150, -42, 8, 84);
    const title = this.add.text(0, -18, STRINGS.act2.fakeVictoryLeverageTag, {
      fontFamily: FONTS.display,
      fontSize: '28px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    title.setOrigin(0.5);
    const sub = this.add.text(0, 20, '直播数据 · 实际血条 ×2', {
      fontFamily: FONTS.mono,
      fontSize: '11px',
      color: CSS.paper,
    });
    sub.setOrigin(0.5);
    panel.add([g, title, sub]);
    panel.setAlpha(0);
    this.tweens.add({ targets: panel, alpha: 1, duration: 220 });
    this.tweens.add({ targets: panel, alpha: 0, delay: 2600, duration: 420, onComplete: () => panel.destroy(true) });
  }

  private clearPlayerBullets(): void {
    this.bullets.getChildren().forEach((child) => {
      if (child.active) {
        child.destroy();
      }
    });
  }

  private handleBossDefeated(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.fightStarted = false;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.clearBossProjectiles();
    this.cleanupViewfinderAttack();
    if (this.pendingCardId) {
      this.cards.acquire(this.pendingCardId);
      this.pendingCardId = null;
    }
    if (this.parryActive) {
      this.quizOverlay?.cancel();
      this.parryActive = false;
    }
    this.clearSpecialStage();
    this.boss.clearTint();
    audio.play('victory');
    this.cameras.main.shake(360, 0.018);
    this.cameras.main.flash(220, 255, 247, 228, false);
    this.hud.toast(STRINGS.act2.bossDefeated, 'neon');
    this.hud.updateBoss(
      this.boss.config.name,
      this.boss.config.title,
      0,
      this.boss.getMaxHp(),
      this.boss.getPhaseNumber(),
      this.boss.getMaxPhases(),
      this.boss.getBar(),
      this.boss.getTotalBars(),
    );

    const arm = this.add.container(0, 0);
    arm.setDepth(98);
    const armG = this.add.graphics();
    armG.lineStyle(22, COLORS.coal, 0.92);
    armG.lineBetween(962, 500, 1004, 428);
    armG.lineStyle(14, COLORS.coalSoft, 1);
    armG.lineBetween(966, 496, 1002, 432);
    armG.lineStyle(4, COLORS.rust, 0.75);
    armG.lineBetween(984, 468, 1000, 440);
    armG.fillStyle(COLORS.paper, 1);
    armG.fillRoundedRect(992, 396, 44, 36, 8);
    armG.fillStyle(COLORS.paperDim, 1);
    armG.fillRoundedRect(992, 424, 14, 22, 6);
    armG.fillRoundedRect(1010, 426, 14, 24, 6);
    armG.fillRoundedRect(1028, 424, 12, 20, 6);
    armG.fillStyle(COLORS.rust, 0.7);
    armG.fillRect(1000, 408, 26, 4);
    arm.add(armG);
    arm.setAlpha(0);
    this.tweens.add({ targets: arm, alpha: 1, duration: 420, ease: 'Cubic.easeOut' });

    const bottle = this.buildBigWaterBottle();
    bottle.setPosition(this.player.x + 42, this.player.y - 42);
    bottle.setDepth(151);
    bottle.setScale(0.4);
    bottle.setAlpha(0);
    this.time.delayedCall(320, () => {
      this.tweens.add({
        targets: bottle,
        x: 1012,
        y: 396,
        scale: 0.92,
        alpha: 1,
        duration: 720,
        ease: 'Cubic.easeOut',
        onComplete: () => {
          audio.play('waterDrip');
          this.tweens.add({ targets: bottle, angle: -28, duration: 280, yoyo: true, repeat: 1, ease: 'Sine.easeInOut' });
          addFloatingLine(this, 1000, 330, STRINGS.act2.bossDrink, COLORS.neon, 18, 1100);
          for (let i = 0; i < 5; i += 1) {
            const drop = this.add.circle(972 + (i % 3) * 10, 352, 3, COLORS.neon, 0.8);
            drop.setDepth(150);
            this.tweens.add({
              targets: drop,
              y: 430,
              alpha: 0,
              duration: 320 + i * 80,
              delay: i * 90,
              onComplete: () => drop.destroy(),
            });
          }
          this.time.delayedCall(380, () => audio.play('waterDrip'));
          this.time.delayedCall(760, () => {
            this.tweens.add({ targets: bottle, alpha: 0, duration: 320, onComplete: () => bottle.destroy(true) });
          });
        },
      });
    });

    const sign = this.add.container(1024, 218);
    sign.setDepth(150);
    sign.setAlpha(0);
    const signG = this.add.graphics();
    signG.lineStyle(6, COLORS.coal, 0.92);
    signG.lineBetween(0, 44, 0, 196);
    signG.lineStyle(2, COLORS.rust, 0.6);
    signG.lineBetween(3, 50, 3, 194);
    signG.fillStyle(COLORS.paper, 0.98);
    signG.fillRect(-118, -48, 236, 96);
    signG.lineStyle(3, COLORS.coal, 0.9);
    signG.strokeRect(-118, -48, 236, 96);
    signG.fillStyle(COLORS.rust, 0.9);
    signG.fillRect(-118, -48, 236, 8);
    sign.add(signG);
    const signText = this.add.text(0, 2, '这是好事呀', {
      fontFamily: FONTS.display,
      fontSize: '24px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    signText.setOrigin(0.5);
    sign.add(signText);

    this.time.delayedCall(1700, () => {
      this.tweens.add({ targets: sign, alpha: 1, y: 208, duration: 320, ease: 'Back.easeOut' });
    });

    this.time.delayedCall(2320, () => {
      this.tweens.add({
        targets: sign,
        scaleX: 0,
        duration: 130,
        ease: 'Cubic.easeIn',
        onComplete: () => {
          signText.setText(STRINGS.act2.bossDefeated);
          signText.setFontSize(19);
          audio.play('stampThud');
          this.cameras.main.flash(120, 255, 247, 228, false);
          this.tweens.add({ targets: sign, scaleX: 1, duration: 150, ease: 'Cubic.easeOut' });
        },
      });
    });
    this.tweens.add({
      targets: this.boss,
      angle: 14,
      y: this.boss.y + 16,
      alpha: 0.82,
      duration: 1500,
      delay: 700,
      ease: 'Sine.easeInOut',
    });
    this.time.delayedCall(3220, () => this.finishRun(true));
  }

  private buildBigWaterBottle(): Phaser.GameObjects.Container {
    const root = this.add.container(0, 0);
    const g = this.add.graphics();
    g.fillStyle(COLORS.coal, 0.28);
    g.fillRoundedRect(-32, -88, 68, 154, 16);
    g.fillStyle(COLORS.neon, 0.3);
    g.fillRoundedRect(-30, -86, 60, 150, 14);
    g.fillStyle(COLORS.neon, 0.5);
    g.fillRoundedRect(-24, -22, 48, 78, 9);
    g.lineStyle(3, COLORS.coal, 0.9);
    g.strokeRoundedRect(-30, -86, 60, 150, 14);
    g.fillStyle(COLORS.warning, 0.95);
    g.fillRect(-17, -102, 34, 18);
    g.lineStyle(2, COLORS.coal, 0.8);
    g.strokeRect(-17, -102, 34, 18);
    g.fillStyle(COLORS.paper, 0.94);
    g.fillRect(-26, -46, 52, 34);
    g.lineStyle(1, COLORS.rust, 0.7);
    g.strokeRect(-26, -46, 52, 34);
    g.fillStyle(COLORS.paper, 0.45);
    g.fillRect(-22, -78, 6, 42);
    root.add(g);
    const label = this.add.text(0, -29, STRINGS.act2.bossBottle, {
      fontFamily: FONTS.display,
      fontSize: '17px',
      color: CSS.coal,
      fontStyle: 'bold',
    });
    label.setOrigin(0.5);
    root.add(label);
    return root;
  }

  private handleDeath(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.fightStarted = false;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.boss.setVelocity(0, 0);
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.clearBossProjectiles();
    this.cleanupViewfinderAttack();
    if (this.parryActive) {
      this.quizOverlay?.cancel();
      this.parryActive = false;
    }
    this.clearSpecialStage();
    audio.play('defeat');
    this.cameras.main.shake(260, 0.016);
    this.cameras.main.flash(180, 168, 58, 34, false);
    const marker = glitchText(this, this.player.x, this.player.y - 96, STRINGS.misc.died, {
      fontFamily: FONTS.display,
      fontSize: '28px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    marker.setDepth(150);
    this.tweens.add({ targets: marker, alpha: 0, y: marker.y - 30, delay: 900, duration: 400 });
    this.time.delayedCall(1500, () => this.finishRun(false));
  }

  private finishRun(victory: boolean): void {
    if (this.transitioning) {
      return;
    }
    this.transitioning = true;
    this.attackEpoch += 1;
    this.cleanupViewfinderAttack();
    this.clearBossProjectiles();
    this.clearSpecialStage();
    this.run.hp = Math.max(0, this.player.getHp());
    this.meme.sync(this.run);
    this.run.cards = [...this.run.cards];
    const payload: ResultPayload = {
      act: 2,
      victory,
      timeMs: elapsedMs(this.run),
      stats: { ...this.run.stats },
      cards: [...this.run.cards],
      reason: victory ? STRINGS.act2.bossDefeatedSub : this.pendingReason,
    };
    audio.setMusic('result');
    this.cameras.main.fadeOut(300, 23, 19, 16);
    this.time.delayedCall(320, () => {
      this.scene.start('Result', { payload, record: true });
    });
  }

  private cleanupScene(): void {
    this.attackEpoch += 1;
    if (this.introSkipHandler) {
      this.input.keyboard?.off('keydown-SPACE', this.introSkipHandler);
      this.input.off('pointerup', this.introSkipHandler);
      this.introSkipHandler = null;
    }
    if (this.cardsChangedHandler) {
      this.events.off('cards-changed', this.cardsChangedHandler);
      this.cardsChangedHandler = null;
    }
    this.quizOverlay = null;
    this.cleanupViewfinderAttack();
    this.clearSpecialStage();
    this.introWorld = null;
    this.introUi = null;
  }
}
