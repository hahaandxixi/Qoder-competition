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
import { BOSS_YAN, STRINGS } from '../data';
import type { BossAttackId, BossPhase, BossSpecialId, ResultPayload, RunState } from '../types/game';
import {
  addFloatingLine,
  addHotTag,
  addScanlines,
  damagePopup,
  glitchText,
  pixelBurst,
  speechBubble,
  spawnDizzyStars,
  stamp,
} from '../art/uiKit';
import { Player, type PlayerCallbacks } from '../entities/Player';
import { Boss } from '../entities/Boss';
import { Ally } from '../entities/Ally';
import { Hud } from '../ui/Hud';
import { TouchControls, isTouchDevice } from '../ui/TouchControls';
import { QuizOverlay } from '../ui/QuizOverlay';
import { CardSystem, type CardHost } from '../systems/CardSystem';
import { MemeMeter } from '../systems/MemeMeter';
import { QuizSystem } from '../systems/QuizSystem';
import { elapsedMs, getRunState } from '../systems/RunState';
import { audio } from '../systems/AudioSystem';
import { voice, type VoicePresenter } from '../systems/VoiceSystem';
import type { VoiceClipName } from '../systems/voiceClips';
import { createVoicePresenter } from '../ui/VoiceSubtitle';

const BOSS_HOME_X = 960;
const BOSS_HOME_Y = 512;
const BOSS_BOUNDS = { minX: 690, maxX: 1130, minY: 386, maxY: 522 } as const;
const GROUND_HAZARD_Y = 548;

type SchoolMoveKind = 'pursue' | 'strafe' | 'hop' | 'feint';

interface RunnerHazard {
  root: Phaser.GameObjects.Container;
  width: number;
  damage: number;
  hit: boolean;
}

interface WaveHazard {
  root: Phaser.GameObjects.Container;
  width: number;
  damage: number;
  hit: boolean;
}

interface BeamHazard {
  root: Phaser.GameObjects.Container;
  g: Phaser.GameObjects.Graphics;
  x: number;
  width: number;
  fireAt: number;
  activeUntil: number;
  fired: boolean;
  hit: boolean;
}

export class SchoolBossScene extends Phaser.Scene {
  private run!: RunState;
  private player!: Player;
  private boss!: Boss;
  private hud!: Hud;
  private touch: TouchControls | null = null;
  private meme!: MemeMeter;
  private cards!: CardSystem;
  private readonly quizSystem = new QuizSystem();
  private quizOverlay: QuizOverlay | null = null;
  private bullets!: Phaser.Physics.Arcade.Group;
  private bossProjectiles!: Phaser.Physics.Arcade.Group;
  private floor!: Phaser.GameObjects.Rectangle;
  private bossShadow!: Phaser.GameObjects.Ellipse;
  private ally: Ally | null = null;
  private fightStarted = false;
  private finished = false;
  private transitioning = false;
  private introActive = false;
  private parryActive = false;
  private parryUsedThisPhase = false;
  private attackBusy = false;
  private nextAttackAt = 0;
  private nextSpecialAt = 0;
  private nextMoveAt = 0;
  private attackEpoch = 0;
  private lastAttack: BossAttackId | null = null;
  private lastMoveKind: SchoolMoveKind | null = null;
  private moveTween: Phaser.Tweens.Tween | null = null;
  private pendingCardId: string | null = null;
  private pendingPhase: BossPhase | null = null;
  private pendingReason = '早八点名未通过';
  private cardsChangedHandler: (() => void) | null = null;
  private specialOverlay: Phaser.GameObjects.Container | null = null;
  private voicePresenter: VoicePresenter | null = null;
  private parentCallOne = false;
  private parentCallTwo = false;
  private readonly runners: RunnerHazard[] = [];
  private readonly waves: WaveHazard[] = [];
  private readonly beams: BeamHazard[] = [];

  constructor() {
    super('SchoolBoss');
  }

  create(): void {
    this.fightStarted = false;
    this.finished = false;
    this.transitioning = false;
    this.introActive = false;
    this.parryActive = false;
    this.parryUsedThisPhase = false;
    this.attackBusy = false;
    this.nextAttackAt = 0;
    this.nextSpecialAt = 0;
    this.nextMoveAt = 0;
    this.attackEpoch = 0;
    this.lastAttack = null;
    this.lastMoveKind = null;
    this.moveTween = null;
    this.pendingCardId = null;
    this.pendingPhase = null;
    this.pendingReason = '早八点名未通过';
    this.ally = null;
    this.quizOverlay = null;
    this.cardsChangedHandler = null;
    this.specialOverlay = null;
    this.voicePresenter = null;
    this.parentCallOne = false;
    this.parentCallTwo = false;
    this.runners.length = 0;
    this.waves.length = 0;
    this.beams.length = 0;

    this.run = getRunState(this);
    this.run.act = 3;
    if (this.run.hp <= 0) {
      this.run.hp = Math.round(PLAYER.maxHp * 0.7);
    }

    this.physics.world.setBounds(0, 0, GAME_WIDTH, GAME_HEIGHT);
    this.cameras.main.setBounds(0, 0, GAME_WIDTH, GAME_HEIGHT);
    this.cameras.main.fadeIn(260, 23, 19, 16);
    audio.resetSceneMix();
    audio.setMusic('boss');
    voice.stopAll();
    voice.resetOneShots();
    voice.preloadAll();
    this.voicePresenter = createVoicePresenter(this);
    voice.setPresenter(this.voicePresenter);

    this.buildArena();
    this.player = new Player(this, 220, 560, this.run.hp, this.makePlayerCallbacks());
    this.player.applyProgression(this.run.meleeOwned === true, this.run.weapon);
    this.meme = new MemeMeter(this.run);
    this.boss = new Boss(this, BOSS_HOME_X, BOSS_HOME_Y, this.makeBossHost(), {
      config: BOSS_YAN,
      texture: TEX.schoolBoss,
      glitchTexture: TEX.schoolBossGlitch,
      glitchTint: COLORS.warning,
      bodyWidth: 110,
      bodyHeight: 178,
      bodyOffsetX: 35,
      bodyOffsetY: 30,
    });
    this.boss.setInvulnerable(2400);
    this.bullets = this.physics.add.group({ allowGravity: false });
    this.bossProjectiles = this.physics.add.group({ allowGravity: false });
    this.setupCollisions();
    this.setupHud();
    this.setupTouch();
    this.touch?.setWeaponButtonVisible(this.player.hasMelee());
    this.setupAmbient();
    this.playIntro();
    addScanlines(this, 90);
    this.events.once('shutdown', () => this.cleanupScene());
  }

  override update(time: number, delta: number): void {
    if (!this.player) {
      return;
    }
    if (this.bossShadow) {
      this.bossShadow.setPosition(this.boss.x, 622);
      const lift = Phaser.Math.Clamp((520 - this.boss.y) / 110, 0, 1);
      this.bossShadow.setScale(1 - lift * 0.32, 1 - lift * 0.42);
      this.bossShadow.setAlpha(0.34 - lift * 0.18);
    }
    if (this.finished) {
      return;
    }
    this.player.tick(time, delta);
    this.quizOverlay?.update(delta);
    this.boss.tick(time);
    this.tickAlly(time);
    this.cleanupProjectiles(time);
    this.updateHazards(time);
    this.boss.setFlipX(this.player.x > this.boss.x);
    this.hud.updatePlayer(this.player.getHp(), this.player.getMaxHp());
    this.hud.updateWeapon(this.player.getWeaponMode(), this.player.hasMelee());
    audio.setTension(this.player.getHp() <= this.player.getMaxHp() * PLAYER.lowHpRatio);
    this.hud.updateMeme(this.meme.getValue(), this.meme.isBurstActive(), this.meme.getStreak());
    this.hud.updateBoss(
      this.boss.config.name,
      this.boss.config.title,
      this.boss.getHp(),
      this.boss.getMaxHp(),
      this.boss.getPhaseNumber(),
      this.boss.getMaxPhases(),
    );
    this.cards.update(delta);
    this.hud.updateActiveEffects(this.cards.getActiveEffects());
    this.meme.update(delta);
    this.run.hp = this.player.getHp();
    this.meme.sync(this.run);
    this.run.cards = [...this.run.cards];

    if (
      this.fightStarted &&
      !this.parryActive &&
      !this.boss.isDead() &&
      !this.boss.isStaggered(time) &&
      !this.attackBusy
    ) {
      if (time >= this.nextSpecialAt && !this.parryUsedThisPhase) {
        this.startParry();
      } else if (time >= this.nextAttackAt) {
        this.performAttack(time);
      }
    }
    this.updateBossMovement(time);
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
        this.checkParentCall(hp);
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
    if (!inFront || Math.abs(dx) > MELEE.reach + 74 || Math.abs(this.boss.y - y) > 150) {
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
    if (this.parryActive || this.finished || this.boss.isDead()) {
      return;
    }
    this.boss.setStagger(MELEE.stunMs, COLORS.warning);
    this.nextAttackAt = this.time.now + MELEE.stunMs + 700;
    this.nextMoveAt = this.time.now + MELEE.stunMs + 300;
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
    this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, TEX.schoolSky).setDisplaySize(GAME_WIDTH, GAME_HEIGHT);
    const overlay = this.add.graphics();
    overlay.fillStyle(COLORS.coal, 0.16);
    overlay.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    overlay.fillStyle(COLORS.warning, 0.08);
    overlay.fillRect(0, 120, GAME_WIDTH, 360);
    overlay.fillStyle(COLORS.coal, 0.45);
    overlay.fillRect(0, 560, GAME_WIDTH, 10);

    this.floor = this.add.rectangle(GAME_WIDTH / 2, 678, GAME_WIDTH, 84, 0x000000, 0);
    this.physics.add.existing(this.floor, true);

    const track = this.add.graphics();
    track.setDepth(4);
    track.lineStyle(3, COLORS.paper, 0.24);
    track.lineBetween(60, 640, 1220, 640);
    track.lineStyle(2, COLORS.warning, 0.28);
    track.lineBetween(120, 604, 520, 604);
    track.lineBetween(726, 604, 1160, 604);
    for (let x = 170; x < 1140; x += 96) {
      track.lineStyle(2, COLORS.paperDim, 0.12);
      track.lineBetween(x, 572, x + 26, 632);
    }

    const stage = this.add.graphics();
    stage.setDepth(5);
    stage.fillStyle(COLORS.coal, 0.8);
    stage.fillRect(936, 546, 312, 42);
    stage.fillStyle(COLORS.rust, 0.7);
    stage.fillRect(936, 546, 312, 6);
    stage.fillStyle(COLORS.paperDim, 0.18);
    stage.fillRect(968, 560, 248, 3);
    stage.fillStyle(COLORS.warning, 0.5);
    stage.fillRect(1078, 534, 28, 12);
    stage.fillRect(1081, 524, 22, 10);

    const chalk = this.add.graphics();
    chalk.setDepth(5);
    chalk.lineStyle(3, COLORS.paperDim, 0.32);
    chalk.strokeRoundedRect(80, 556, 214, 64, 10);
    chalk.lineStyle(2, COLORS.paperDim, 0.18);
    chalk.lineBetween(96, 596, 176, 596);
    chalk.lineBetween(96, 606, 146, 606);

    this.bossShadow = this.add.ellipse(BOSS_HOME_X, 622, 112, 18, 0x000000, 0.34);
    this.bossShadow.setDepth(8);

    for (let i = 0; i < 11; i += 1) {
      const dust = this.add.image(Phaser.Math.Between(50, 1230), Phaser.Math.Between(130, 540), TEX.dust);
      dust.setAlpha(Phaser.Math.FloatBetween(0.06, 0.16));
      dust.setTint(i % 2 === 0 ? COLORS.warning : COLORS.paperDim);
      this.tweens.add({
        targets: dust,
        y: dust.y - Phaser.Math.Between(30, 74),
        alpha: 0,
        duration: Phaser.Math.Between(2400, 5600),
        repeat: -1,
        delay: Phaser.Math.Between(0, 1800),
        onRepeat: () => {
          dust.setPosition(Phaser.Math.Between(50, 1230), Phaser.Math.Between(330, 540));
          dust.setAlpha(Phaser.Math.FloatBetween(0.06, 0.16));
        },
      });
    }

    const leftTag = addHotTag(this, 148, 172, '早八点名 · 一个都别跑', COLORS.warning, -0.03);
    leftTag.setDepth(95);
    const rightTag = addHotTag(this, 1132, 176, '跑操方阵 · 队形别乱', COLORS.neon, 0.025);
    rightTag.setDepth(95);

    const chalkText = this.add.text(116, 624, '绝境禁区 · 圈内已无蟹', {
      fontFamily: FONTS.mono,
      fontSize: '10px',
      color: CSS.paperDim,
    });
    chalkText.setOrigin(0, 0.5);
    chalkText.setAlpha(0.5);
    chalkText.setDepth(6);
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
      const bullet = this.projectileFrom(this.bossProjectiles, a, b);
      if (bullet?.active) {
        pixelBurst(this, bullet.x, bullet.y, COLORS.rust, 2, 0.5);
        bullet.destroy();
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
      const damage = Number(projectile.getData('damage') ?? BOSS.projectileDamage);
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
        if (this.finished || this.transitioning || this.parryActive || this.introActive) {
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

  private setupTouch(): void {
    if (isTouchDevice()) {
      this.touch = new TouchControls(this, this.player);
    }
  }

  private setupAmbient(): void {
    this.time.addEvent({
      delay: 2400,
      loop: true,
      callback: () => {
        if (this.finished || !this.fightStarted) {
          return;
        }
        const text = Phaser.Utils.Array.GetRandom(STRINGS.act3.barrage as string[]) as string;
        const x = Phaser.Math.Between(180, GAME_WIDTH - 180);
        const label = this.add.text(x, 300, text, {
          fontFamily: FONTS.body,
          fontSize: `${Phaser.Math.Between(14, 20)}px`,
          color: Math.random() > 0.5 ? CSS.paper : CSS.warning,
          fontStyle: 'bold',
          stroke: CSS.coal,
          strokeThickness: 4,
        });
        label.setOrigin(0.5);
        label.setAlpha(0.46);
        label.setDepth(96);
        this.tweens.add({
          targets: label,
          y: label.y + 130,
          alpha: 0,
          duration: 2500,
          ease: 'Sine.easeIn',
          onComplete: () => label.destroy(),
        });
      },
    });
  }

  private playIntro(): void {
    this.introActive = true;
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.hud.setVisible(false);
    const root = this.add.container(0, 0);
    root.setScrollFactor(0);
    root.setDepth(440);
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.coal, 0.68);
    dim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(dim);
    const panel = this.add.graphics();
    panel.fillStyle(COLORS.coal, 0.94);
    panel.fillRect(170, 238, 940, 226);
    panel.lineStyle(3, COLORS.warning, 0.82);
    panel.strokeRect(170, 238, 940, 226);
    panel.fillStyle(COLORS.rust, 0.9);
    panel.fillRect(170, 238, 10, 226);
    root.add(panel);
    const title = glitchText(this, GAME_WIDTH / 2, 310, STRINGS.act3.bossIntroTitle, {
      fontFamily: FONTS.display,
      fontSize: '42px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
    const tag = addHotTag(this, GAME_WIDTH / 2, 368, STRINGS.act3.bossIntroTag, COLORS.warning, -0.015);
    const line = this.add.text(GAME_WIDTH / 2, 414, STRINGS.act3.bossFirstHint, {
      fontFamily: FONTS.body,
      fontSize: '17px',
      color: CSS.paperDim,
    });
    line.setOrigin(0.5);
    root.add([title, tag, line]);
    root.setAlpha(0);
    this.tweens.add({ targets: root, alpha: 1, duration: 220, ease: 'Sine.easeOut' });
    this.time.delayedCall(1500, () => {
      if (this.finished) {
        return;
      }
      this.tweens.add({
        targets: root,
        alpha: 0,
        duration: 260,
        ease: 'Sine.easeIn',
        onComplete: () => root.destroy(true),
      });
      this.introActive = false;
      this.hud.setVisible(true);
      this.player.setControlEnabled(true);
      this.touch?.setEnabled(true);
      this.startFight();
    });
  }

  private startFight(): void {
    if (this.finished || this.fightStarted) {
      return;
    }
    this.fightStarted = true;
    this.boss.setInvulnerable(0);
    this.nextAttackAt = this.time.now + 1100;
    this.nextSpecialAt = this.time.now + 3800;
    this.nextMoveAt = this.time.now + 500;
    this.hud.toast(STRINGS.act3.bossFirstHint, 'neon');
    this.speakYan('teacherIntro', BOSS_YAN.intro, COLORS.warning, 'yan-intro', true);
    this.time.delayedCall(650, () => {
      if (this.finished || this.parryActive) {
        return;
      }
      const warning = addHotTag(this, 842, 330, '首招预警 · 酒妖老师会先换位', COLORS.warning, -0.02);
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
        this.stopBossMotion();
        this.boss.setVelocity(0, 0);
        this.nextAttackAt = this.time.now + MELEE.stunMs + 700;
        this.nextMoveAt = this.time.now + MELEE.stunMs + 300;
      },
      onFakeVictory: () => undefined,
      onDefeated: () => this.handleBossDefeated(),
    };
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
    if (this.ally && this.ally.active) {
      this.ally.destroy();
    }
    this.ally = new Ally(
      this,
      this.player,
      durationMs,
      () => !this.boss.isDead(),
      (x, y) => this.fireAllyShot(x, y),
    );
    return true;
  }

  private freezeBoss(durationMs: number): boolean {
    if (this.finished || this.boss.isDead()) {
      return false;
    }
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.stopBossMotion();
    this.boss.setVelocity(0, 0);
    this.clearHazards();
    this.boss.setStagger(durationMs);
    this.hud.toast(STRINGS.boss.staggerLine, 'neon');
    this.nextMoveAt = this.time.now + durationMs + 500;
    return true;
  }

  private doScreenClear(): number {
    let cleared = 0;
    const bullets = [...this.bossProjectiles.getChildren()] as Phaser.Physics.Arcade.Image[];
    bullets.forEach((bullet) => {
      if (bullet.active) {
        bullet.destroy();
        cleared += 1;
      }
    });
    this.clearHazards();
    if (!this.boss.isDead()) {
      this.boss.takeDamage(CARD.screenClearDamage);
    }
    this.cameras.main.flash(160, 75, 227, 200, false);
    return cleared;
  }

  private performAttack(time: number): void {
    if (!this.fightStarted || this.finished || this.boss.isDead()) {
      return;
    }
    const phase = this.boss.getPhaseConfig();
    this.stopBossMotion();
    this.attackBusy = true;
    this.attackEpoch += 1;
    const epoch = this.attackEpoch;
    this.nextAttackAt = time + phase.attackIntervalMs;
    const pool = phase.attackPool.filter((attack) => attack !== this.lastAttack);
    const options = pool.length > 0 ? pool : phase.attackPool;
    const attack = options[Math.floor(Math.random() * options.length)] ?? 'run_formation';
    this.lastAttack = attack;
    switch (attack) {
      case 'run_formation':
        this.attackRunFormation(epoch, phase);
        break;
      case 'shoe_missile':
        this.attackShoeMissile(epoch, phase);
        break;
      case 'exercise_wave':
        this.attackExerciseWave(epoch, phase);
        break;
      case 'detention_laser':
        this.attackDetentionLaser(epoch, phase);
        break;
      default:
        this.attackShoeMissile(epoch, phase);
        break;
    }
  }

  private attackAlive(epoch: number): boolean {
    return this.fightStarted && !this.finished && !this.boss.isDead() && epoch === this.attackEpoch;
  }

  private finishAttack(epoch: number): void {
    if (!this.attackAlive(epoch)) {
      return;
    }
    this.attackBusy = false;
    this.boss.clearTint();
    this.nextMoveAt = this.time.now + 200;
  }

  private updateBossMovement(time: number): void {
    if (!this.fightStarted || this.finished || this.introActive || this.parryActive) {
      return;
    }
    if (this.boss.isDead() || this.boss.isStaggered(time) || this.attackBusy) {
      return;
    }
    if (this.moveTween?.isPlaying()) {
      return;
    }
    this.moveTween = null;
    if (time < this.nextMoveAt) {
      return;
    }
    this.startManeuver();
  }

  private startManeuver(): void {
    const playerClose = Math.abs(this.player.x - this.boss.x) < 180;
    let pool: SchoolMoveKind[] = ['pursue', 'strafe', 'hop', 'feint'];
    if (this.lastMoveKind) {
      pool = pool.filter((kind) => kind !== this.lastMoveKind);
    }
    if (playerClose) {
      pool = pool.filter((kind) => kind === 'hop' || kind === 'strafe');
    }
    const phase = this.boss.getPhaseNumber();
    if (phase >= 2 && !pool.includes('feint')) {
      pool.push('feint');
    }
    const kind = Phaser.Utils.Array.GetRandom(pool.length > 0 ? pool : (['strafe'] as SchoolMoveKind[]));
    this.lastMoveKind = kind;
    const pause = phase >= 3 ? Phaser.Math.Between(130, 280) : Phaser.Math.Between(240, 520);
    switch (kind) {
      case 'pursue': {
        const targetX = Phaser.Math.Clamp(
          this.player.x + (this.player.x > this.boss.x ? -210 : 210),
          BOSS_BOUNDS.minX,
          BOSS_BOUNDS.maxX,
        );
        const targetY = Phaser.Math.Clamp(this.boss.y + Phaser.Math.Between(-36, 52), 424, BOSS_BOUNDS.maxY);
        this.moveBossTo(targetX, targetY, phase >= 3 ? 300 : 420, 0);
        break;
      }
      case 'hop': {
        const targetX = Phaser.Math.Clamp(
          this.boss.x + Phaser.Math.Between(-260, 260),
          BOSS_BOUNDS.minX,
          BOSS_BOUNDS.maxX,
        );
        const targetY = Phaser.Math.Between(BOSS_BOUNDS.minY, 438);
        this.moveBossTo(targetX, targetY, 430, 46);
        break;
      }
      case 'feint': {
        const targetX = Phaser.Math.Clamp(
          this.player.x + (this.player.x > this.boss.x ? 150 : -150),
          BOSS_BOUNDS.minX,
          BOSS_BOUNDS.maxX,
        );
        this.moveBossTo(targetX, 474, 170, 18);
        break;
      }
      default: {
        const targetX = this.boss.x < (BOSS_BOUNDS.minX + BOSS_BOUNDS.maxX) / 2
          ? Phaser.Math.Between(980, BOSS_BOUNDS.maxX)
          : Phaser.Math.Between(BOSS_BOUNDS.minX, 860);
        this.moveBossTo(targetX, Phaser.Math.Between(432, BOSS_BOUNDS.maxY), 380, 14);
        break;
      }
    }
    this.spawnAfterimage();
    this.tweens.add({
      targets: this.boss,
      scaleX: { from: this.boss.scaleX * 0.97, to: this.boss.scaleX },
      scaleY: { from: this.boss.scaleY * 1.03, to: this.boss.scaleY },
      duration: 160,
    });
    this.nextMoveAt = this.time.now + pause + 380;
  }

  private moveBossTo(targetX: number, targetY: number, duration: number, arc: number): void {
    this.stopBossMotion();
    const startX = this.boss.x;
    const startY = this.boss.y;
    const progress = { t: 0 };
    let tween: Phaser.Tweens.Tween;
    tween = this.tweens.add({
      targets: progress,
      t: 1,
      duration,
      ease: 'Sine.easeInOut',
      onUpdate: () => {
        const t = progress.t;
        this.boss.setPosition(
          Phaser.Math.Linear(startX, targetX, t),
          Phaser.Math.Linear(startY, targetY, t) - Math.sin(Math.PI * t) * arc,
        );
      },
      onComplete: () => {
        if (this.moveTween === tween) {
          this.moveTween = null;
        }
      },
    });
    this.moveTween = tween;
  }

  private stopBossMotion(): void {
    if (this.moveTween) {
      this.moveTween.stop();
      this.moveTween = null;
    }
  }

  private spawnAfterimage(): void {
    if (this.boss.isDead()) {
      return;
    }
    const ghost = this.add.image(this.boss.x, this.boss.y, TEX.schoolBossGlitch);
    ghost.setDepth(22);
    ghost.setTint(COLORS.warning);
    ghost.setAlpha(0.24);
    ghost.setFlipX(this.boss.flipX);
    this.tweens.add({
      targets: ghost,
      alpha: 0,
      x: ghost.x + (this.boss.flipX ? 28 : -28),
      duration: 260,
      onComplete: () => ghost.destroy(),
    });
  }

  private attackRunFormation(epoch: number, phase: BossPhase): void {
    this.boss.setTint(COLORS.warning);
    this.showBossLine('跑操方阵，全体都有！', COLORS.warning, 'teacherFormation');
    audio.play('shoot');
    const targetX = this.player.x < GAME_WIDTH / 2 ? BOSS_BOUNDS.maxX - 40 : BOSS_BOUNDS.minX + 40;
    this.moveBossTo(targetX, 452, 340, 32);
    this.time.delayedCall(320, () => {
      if (!this.attackAlive(epoch)) {
        return;
      }
      this.spawnRunner(this.player.x < GAME_WIDTH / 2 ? 1 : -1, 320);
    });
    this.time.delayedCall(720, () => {
      if (!this.attackAlive(epoch)) {
        return;
      }
      this.spawnRunner(this.player.x < GAME_WIDTH / 2 ? 1 : -1, 284);
    });
    if (phase.phase >= 2) {
      this.time.delayedCall(1080, () => {
        if (!this.attackAlive(epoch)) {
          return;
        }
        this.spawnRunner(this.player.x < GAME_WIDTH / 2 ? -1 : 1, 252);
      });
    }
    this.time.delayedCall(phase.phase >= 2 ? 1580 : 1380, () => this.finishAttack(epoch));
  }

  private spawnRunner(dir: 1 | -1, speed: number): void {
    const startX = dir > 0 ? -110 : GAME_WIDTH + 110;
    const endX = dir > 0 ? GAME_WIDTH + 140 : -140;
    const root = this.add.container(startX, 602);
    root.setDepth(19);
    for (let i = 0; i < 4; i += 1) {
      const runner = this.add.image(-42 + i * 30, 0, TEX.prefect);
      runner.setOrigin(0.5, 1);
      runner.setScale(1.35);
      runner.setFlipX(dir < 0);
      runner.setTint(i % 2 === 0 ? 0xffffff : COLORS.paperDim);
      root.add(runner);
    }
    const dust = this.add.ellipse(0, 4, 112, 12, COLORS.paperDim, 0.18);
    root.add(dust);
    const label = this.add.text(0, -58, '跑操方阵', {
      fontFamily: FONTS.mono,
      fontSize: '10px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    label.setOrigin(0.5);
    root.add(label);
    const hazard: RunnerHazard = {
      root,
      width: 94,
      damage: 12,
      hit: false,
    };
    this.runners.push(hazard);
    const distance = Math.abs(endX - startX);
    this.tweens.add({
      targets: root,
      x: endX,
      duration: (distance / speed) * 1000,
      ease: 'Linear',
      onComplete: () => {
        const index = this.runners.indexOf(hazard);
        if (index >= 0) {
          this.runners.splice(index, 1);
        }
        if (root.active) {
          root.destroy(true);
        }
      },
    });
  }

  private attackShoeMissile(epoch: number, phase: BossPhase): void {
    this.boss.setTint(COLORS.warning);
    this.showBossLine('鞋带松了？老师帮你检查。', COLORS.warning, 'teacherShoe');
    const targetX = Phaser.Math.Clamp(this.player.x, 210, GAME_WIDTH - 210);
    this.moveBossTo(targetX, 386, 320, 58);
    this.time.delayedCall(360, () => {
      if (!this.attackAlive(epoch)) {
        return;
      }
      this.launchShoeVolley(phase.phase >= 3 ? 5 : 3);
    });
    if (phase.phase >= 2) {
      this.time.delayedCall(1120, () => {
        if (!this.attackAlive(epoch)) {
          return;
        }
        this.launchShoeVolley(phase.phase >= 3 ? 3 : 2);
      });
    }
    this.time.delayedCall(phase.phase >= 2 ? 1960 : 1620, () => this.finishAttack(epoch));
  }

  private launchShoeVolley(count: number): void {
    const aimX = Phaser.Math.Clamp(this.player.x, 190, GAME_WIDTH - 190);
    const gap = count > 3 ? 105 : 145;
    for (let i = 0; i < count; i += 1) {
      const offset = (i - (count - 1) / 2) * gap;
      const tx = Phaser.Math.Clamp(aimX + offset, 150, GAME_WIDTH - 150);
      const warn = this.add.ellipse(tx, 628, 86, 22, COLORS.warning, 0.14);
      warn.setStrokeStyle(2, COLORS.warning, 0.7);
      warn.setDepth(18);
      this.tweens.add({
        targets: warn,
        scaleX: 1.4,
        scaleY: 1.4,
        alpha: 0.42,
        duration: 340,
        yoyo: true,
        onComplete: () => warn.destroy(),
      });
      this.time.delayedCall(320 + i * 55, () => {
        if (!this.fightStarted || this.finished || this.boss.isDead()) {
          return;
        }
        this.spawnShoe(tx);
      });
    }
  }

  private spawnShoe(targetX: number): void {
    if (!this.boss.active || this.boss.isDead()) {
      return;
    }
    const startX = this.boss.x + Phaser.Math.Between(-24, 24);
    const startY = this.boss.y + 34;
    const shoe = this.bossProjectiles.create(startX, startY, TEX.shoe) as Phaser.Physics.Arcade.Image;
    shoe.setDepth(21);
    shoe.setScale(1.5);
    const body = shoe.body as Phaser.Physics.Arcade.Body;
    body.setAllowGravity(true);
    body.setSize(24, 12);
    const flight = 0.72;
    const gravity = this.physics.world.gravity.y;
    const vx = (targetX - startX) / flight;
    const vy = (620 - startY - 0.5 * gravity * flight * flight) / flight;
    body.setVelocity(vx, vy);
    body.setAngularVelocity(Phaser.Math.Between(-720, 720));
    shoe.setData('damage', 14);
    shoe.setData('expireAt', this.time.now + 1800);
    shoe.setData('spin', 9);
  }

  private attackExerciseWave(epoch: number, phase: BossPhase): void {
    this.boss.setTint(COLORS.neon);
    this.showBossLine('眼保健操，闭眼！', COLORS.neon);
    const targetX = Phaser.Math.Clamp(this.boss.x + (this.boss.x < 900 ? 170 : -170), 760, 1080);
    this.moveBossTo(targetX, 488, 280, 22);
    this.time.delayedCall(260, () => {
      if (!this.attackAlive(epoch)) {
        return;
      }
      this.spawnWave(-1, phase.phase);
      this.spawnWave(1, phase.phase);
    });
    this.time.delayedCall(760, () => {
      if (!this.attackAlive(epoch) || phase.phase < 2) {
        return;
      }
      this.spawnWave(-1, phase.phase);
      this.spawnWave(1, phase.phase);
    });
    this.time.delayedCall(phase.phase >= 2 ? 1580 : 1420, () => this.finishAttack(epoch));
  }

  private spawnWave(dir: 1 | -1, phase: number): void {
    const startX = this.boss.x;
    const endX = dir > 0 ? GAME_WIDTH + 80 : -80;
    const root = this.add.container(startX, 604);
    root.setDepth(18);
    const g = this.add.graphics();
    g.fillStyle(COLORS.warning, 0.13);
    g.fillEllipse(0, 0, 64, 96);
    g.lineStyle(3, COLORS.neon, 0.85);
    g.strokeEllipse(0, 0, 56, 88);
    g.lineStyle(2, COLORS.paper, 0.45);
    g.strokeEllipse(0, 0, 34, 62);
    g.fillStyle(COLORS.paper, 0.14);
    g.fillRect(-3, -48, 6, 92);
    root.add(g);
    const hazard: WaveHazard = { root, width: 58, damage: 12, hit: false };
    this.waves.push(hazard);
    audio.play('shoot');
    const speed = 380 + phase * 55;
    this.tweens.add({
      targets: root,
      x: endX,
      duration: (Math.abs(endX - startX) / speed) * 1000,
      ease: 'Linear',
      onComplete: () => {
        const index = this.waves.indexOf(hazard);
        if (index >= 0) {
          this.waves.splice(index, 1);
        }
        if (root.active) {
          root.destroy(true);
        }
      },
    });
  }

  private attackDetentionLaser(epoch: number, phase: BossPhase): void {
    this.boss.setTint(COLORS.rust);
    this.showBossLine('拖堂结界，谁都不许走。', COLORS.rust);
    const targetX = this.player.x > GAME_WIDTH / 2 ? 748 : 1062;
    this.moveBossTo(targetX, 430, 300, 34);
    this.time.delayedCall(300, () => {
      if (!this.attackAlive(epoch)) {
        return;
      }
      this.spawnBeam(Phaser.Math.Clamp(this.player.x, 120, GAME_WIDTH - 120), 540);
    });
    if (phase.phase >= 2) {
      this.time.delayedCall(760, () => {
        if (!this.attackAlive(epoch)) {
          return;
        }
        this.spawnBeam(Phaser.Math.Clamp(this.player.x + Phaser.Math.Between(-120, 120), 120, GAME_WIDTH - 120), 520);
      });
    }
    if (phase.phase >= 3) {
      this.time.delayedCall(1220, () => {
        if (!this.attackAlive(epoch)) {
          return;
        }
        this.spawnBeam(Phaser.Math.Clamp(this.player.x, 120, GAME_WIDTH - 120), 480);
      });
    }
    this.time.delayedCall(phase.phase >= 3 ? 2080 : 1780, () => this.finishAttack(epoch));
  }

  private spawnBeam(x: number, warnMs: number): void {
    const width = 84;
    const root = this.add.container(x, 0);
    root.setDepth(17);
    const g = this.add.graphics();
    g.fillStyle(COLORS.rust, 0.12);
    g.fillRect(-width / 2, 154, width, 486);
    g.lineStyle(2, COLORS.warning, 0.62);
    g.strokeRect(-width / 2, 154, width, 486);
    g.fillStyle(COLORS.warning, 0.7);
    g.fillRect(-width / 2, 154, width, 5);
    for (let y = 182; y < 620; y += 28) {
      g.fillStyle(COLORS.paperDim, 0.22);
      g.fillRect(-width / 2 + 6, y, width - 12, 2);
    }
    root.add(g);
    const label = this.add.text(0, 128, '再讲两分钟', {
      fontFamily: FONTS.mono,
      fontSize: '12px',
      color: CSS.warning,
      fontStyle: 'bold',
    });
    label.setOrigin(0.5);
    root.add(label);
    const beam: BeamHazard = {
      root,
      g,
      x,
      width,
      fireAt: this.time.now + warnMs,
      activeUntil: this.time.now + warnMs + 230,
      fired: false,
      hit: false,
    };
    this.beams.push(beam);
  }

  private updateHazards(time: number): void {
    for (const runner of this.runners) {
      if (!runner.root.active || runner.hit) {
        continue;
      }
      if (
        Math.abs(this.player.x - runner.root.x) < runner.width / 2 + 18 &&
        this.player.y > GROUND_HAZARD_Y
      ) {
        runner.hit = true;
        this.player.takeDamage(runner.damage, runner.root.x);
      }
    }
    for (const wave of this.waves) {
      if (!wave.root.active || wave.hit) {
        continue;
      }
      if (
        Math.abs(this.player.x - wave.root.x) < wave.width / 2 + 18 &&
        this.player.y > GROUND_HAZARD_Y
      ) {
        wave.hit = true;
        this.player.takeDamage(wave.damage, wave.root.x);
      }
    }
    for (const beam of this.beams) {
      if (!beam.root.active) {
        continue;
      }
      if (!beam.fired && time >= beam.fireAt) {
        beam.fired = true;
        this.fireBeam(beam);
      }
      if (!beam.hit && beam.fired && time <= beam.activeUntil) {
        if (Math.abs(this.player.x - beam.x) <= beam.width / 2 + 10) {
          beam.hit = true;
          this.player.takeDamage(16, beam.x);
        }
      }
    }
  }

  private fireBeam(beam: BeamHazard): void {
    const { g, width } = beam;
    g.clear();
    g.fillStyle(COLORS.rust, 0.7);
    g.fillRect(-width / 2 + 8, 154, width - 16, 486);
    g.fillStyle(COLORS.warning, 0.92);
    g.fillRect(-width / 2 + 20, 154, width - 40, 486);
    g.fillStyle(COLORS.paper, 0.95);
    g.fillRect(-10, 154, 20, 486);
    g.fillStyle(COLORS.white, 0.9);
    g.fillRect(-4, 154, 8, 486);
    this.cameras.main.shake(160, 0.008);
    this.cameras.main.flash(100, 232, 178, 58, false);
    audio.play('stampThud');
    this.time.delayedCall(260, () => {
      if (beam.root.active) {
        beam.root.destroy(true);
      }
      const index = this.beams.indexOf(beam);
      if (index >= 0) {
        this.beams.splice(index, 1);
      }
    });
  }

  private clearHazards(): void {
    [...this.runners].forEach((runner) => {
      this.tweens.killTweensOf(runner.root);
      if (runner.root.active) {
        runner.root.destroy(true);
      }
    });
    [...this.waves].forEach((wave) => {
      this.tweens.killTweensOf(wave.root);
      if (wave.root.active) {
        wave.root.destroy(true);
      }
    });
    [...this.beams].forEach((beam) => {
      if (beam.root.active) {
        beam.root.destroy(true);
      }
    });
    this.runners.length = 0;
    this.waves.length = 0;
    this.beams.length = 0;
  }

  private pickTaunt(): string {
    const taunts = this.boss.config.taunts;
    return taunts[Math.floor(Math.random() * taunts.length)] ?? '早八点名，一个都别跑！';
  }

  private speakYan(
    clip: VoiceClipName,
    text: string,
    color: number,
    dedupeKey?: string,
    subtitle = false,
  ): void {
    voice.speak({
      clip,
      speaker: BOSS_YAN.name,
      text,
      ownerId: 'yan-boss',
      x: this.boss.x,
      y: this.boss.y - 120,
      color,
      priority: 2,
      dedupeKey,
      subtitle,
    });
  }

  private showBossLine(text: string, color: number, voiceClip?: VoiceClipName): void {
    addFloatingLine(this, this.boss.x, this.boss.y - 132, text, color, 18, 1100);
    if (voiceClip) {
      this.speakYan(voiceClip, text, color, `yan-attack-${voiceClip}`);
    }
  }

  private checkParentCall(hp: number): void {
    if (this.finished || this.boss.isDead() || hp <= 0) {
      return;
    }
    const ratio = hp / this.player.getMaxHp();
    if (ratio <= 0.6 && !this.parentCallOne) {
      this.parentCallOne = true;
      this.showBossLine('把你家长叫来！', COLORS.rust, 'parentCall');
    } else if (ratio <= 0.3 && !this.parentCallTwo) {
      this.parentCallTwo = true;
      this.showBossLine('明天让你爸来学校一趟！', COLORS.rust, 'parentVisit');
    }
  }

  private startParry(): void {
    if (this.finished || this.parryActive || this.parryUsedThisPhase || this.boss.isDead()) {
      return;
    }
    this.parryUsedThisPhase = true;
    this.parryActive = true;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.stopBossMotion();
    this.clearBossProjectiles();
    this.clearHazards();
    this.boss.setVelocity(0, 0);
    this.boss.setTint(COLORS.neon);
    this.pendingCardId = null;
    const phase = this.boss.getPhaseConfig();
    this.showSpecialTag(phase.special ?? null);
    audio.play('stagger');
    this.stageSpecial(phase);
  }

  private showSpecialTag(special: BossSpecialId | null): void {
    const label =
      special === 'whistle_rollcall'
        ? STRINGS.act3.specialWhistle
        : special === 'eye_check'
          ? STRINGS.act3.specialEyes
          : special === 'detention_zone'
            ? STRINGS.act3.specialDetention
            : STRINGS.boss.specialPrompt;
    const tag = addHotTag(this, this.boss.x, this.boss.y - 168, label, COLORS.rust, -0.02);
    tag.setDepth(97);
    this.tweens.add({
      targets: tag,
      alpha: 0,
      delay: 1250,
      duration: 360,
      onComplete: () => tag.destroy(),
    });
  }

  private stageSpecial(phase: BossPhase): void {
    const root = this.add.container(0, 0);
    root.setScrollFactor(0);
    root.setDepth(58);
    this.specialOverlay = root;
    const dim = this.add.graphics();
    dim.fillStyle(COLORS.coal, 0.45);
    dim.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    root.add(dim);
    const special = phase.special;
    if (special === 'whistle_rollcall') {
      const ring = this.add.graphics();
      for (let i = 0; i < 3; i += 1) {
        ring.lineStyle(3, COLORS.warning, 0.5 - i * 0.12);
        ring.strokeCircle(GAME_WIDTH / 2, 300, 76 + i * 44);
      }
      root.add(ring);
      const text = glitchText(this, GAME_WIDTH / 2, 290, '哔——', {
        fontFamily: FONTS.display,
        fontSize: '78px',
        color: CSS.warning,
        fontStyle: 'bold',
      });
      const sub = this.add.text(GAME_WIDTH / 2, 374, STRINGS.act3.whistleLine, {
        fontFamily: FONTS.body,
        fontSize: '20px',
        color: CSS.paper,
      });
      sub.setOrigin(0.5);
      root.add([text, sub]);
      audio.play('stampThud');
      this.speakYan('teacherRollcall', '吹哨！全体都有，跑起来！', COLORS.warning);
    } else if (special === 'eye_check') {
      const top = this.add.graphics();
      top.fillStyle(COLORS.coal, 0.92);
      top.fillRect(0, 0, GAME_WIDTH, 154);
      const bottom = this.add.graphics();
      bottom.fillStyle(COLORS.coal, 0.92);
      bottom.fillRect(0, 566, GAME_WIDTH, 154);
      const text = glitchText(this, GAME_WIDTH / 2, 300, '闭眼！', {
        fontFamily: FONTS.display,
        fontSize: '86px',
        color: CSS.neon,
        fontStyle: 'bold',
      });
      const sub = this.add.text(GAME_WIDTH / 2, 380, STRINGS.act3.eyeLine, {
        fontFamily: FONTS.body,
        fontSize: '20px',
        color: CSS.paper,
      });
      sub.setOrigin(0.5);
      root.add([top, bottom, text, sub]);
      audio.play('paper');
      this.speakYan('teacherEyes', '闭眼，检查有没有人偷看。', COLORS.neon);
    } else {
      const border = this.add.graphics();
      border.lineStyle(8, COLORS.rust, 0.72);
      border.strokeRect(14, 14, GAME_WIDTH - 28, GAME_HEIGHT - 28);
      const clock = this.add.graphics();
      clock.lineStyle(4, COLORS.warning, 0.85);
      clock.strokeCircle(GAME_WIDTH / 2, 286, 66);
      clock.lineBetween(GAME_WIDTH / 2, 286, GAME_WIDTH / 2, 238);
      clock.lineBetween(GAME_WIDTH / 2, 286, GAME_WIDTH / 2 + 40, 310);
      const text = glitchText(this, GAME_WIDTH / 2, 380, '再讲两分钟', {
        fontFamily: FONTS.display,
        fontSize: '48px',
        color: CSS.warning,
        fontStyle: 'bold',
      });
      const sub = this.add.text(GAME_WIDTH / 2, 436, STRINGS.act3.detentionLine, {
        fontFamily: FONTS.body,
        fontSize: '19px',
        color: CSS.paper,
      });
      sub.setOrigin(0.5);
      root.add([border, clock, text, sub]);
      audio.play('stagger');
      this.speakYan('teacherDetention', '再讲两分钟。谁都不许走。', COLORS.rust);
    }
    root.setAlpha(0);
    this.tweens.add({ targets: root, alpha: 1, duration: 180, ease: 'Sine.easeOut' });
    this.time.delayedCall(900, () => {
      if (!this.parryActive || this.finished) {
        return;
      }
      this.openParryQuiz(phase);
    });
  }

  private openParryQuiz(phase: BossPhase): void {
    const prepared = this.quizSystem.prepareParry(phase.parryQuestionId);
    this.quizOverlay = new QuizOverlay(this, {
      mode: 'parry',
      prepared,
      windowMs: QUIZ.parryWindowMs,
      onResolve: (result) => {
        if (this.finished) {
          return;
        }
        const reflect = phase.reflectDamage ?? BOSS.reflectDamage;
        if (result.correct) {
          this.run.stats.correct += 1;
          this.run.stats.parries += 1;
          const memeResult = this.meme.addCorrect(MEME.bossCorrect);
          if (memeResult.burstStarted) {
            audio.play('burst');
            this.hud.toast(STRINGS.toasts.burst, 'neon');
          }
          this.pendingCardId = prepared.question.cardId;
          this.boss.takeDamage(reflect);
          this.boss.setStagger(phase.staggerMs);
          this.clearBossProjectiles();
          this.clearHazards();
          this.cameras.main.flash(220, 255, 247, 228, false);
          this.cameras.main.shake(230, 0.016);
          this.physics.world.pause();
          this.time.delayedCall(COMBAT.hitstopHeavyMs, () => this.physics.world.resume());
          damagePopup(this, this.boss.x, this.boss.y - 90, `-${reflect}`, COLORS.neon, 36);
          this.spawnParryBurst();
          this.hud.toast(STRINGS.quiz.parrySuccess, 'neon');
          audio.play('stampThud');
          addFloatingLine(this, this.boss.x, this.boss.y - 142, STRINGS.act3.clearLine, COLORS.warning, 18, 1400);
        } else {
          if (result.timedOut) {
            this.run.stats.timeouts += 1;
          } else {
            this.run.stats.wrong += 1;
          }
          this.meme.registerWrong();
          this.pendingReason = '认梗失误，被早八点名带走';
          const actual = this.player.takeDamage(BOSS.quizFailDamage, this.boss.x, true);
          if (actual > 0) {
            this.cameras.main.shake(160, 0.01);
          }
          this.hud.toast(STRINGS.quiz.parryFail, 'rust');
          voice.speak({
            clip: 'parentQuiz',
            speaker: BOSS_YAN.name,
            text: '答不出来？把你家长叫来！',
            ownerId: 'yan-boss',
            x: this.boss.x,
            y: this.boss.y - 120,
            color: COLORS.rust,
            priority: 1,
            dedupeKey: 'yan-parent-quiz',
          });
          if (!this.player.isDead()) {
            this.pendingReason = '早八点名未通过';
          }
        }
      },
      onClose: () => {
        this.quizOverlay = null;
        this.parryActive = false;
        this.clearSpecialStage(460);
        if (this.finished) {
          return;
        }
        if (!this.boss.isStaggered(this.time.now)) {
          this.boss.clearTint();
        }
        this.boss.setVelocity(0, 0);
        const advancedPhase = this.pendingPhase;
        this.pendingPhase = null;
        this.nextSpecialAt = this.time.now + (advancedPhase ? 1200 : BOSS.specialCooldownMs);
        this.nextAttackAt = this.time.now + 1000;
        this.nextMoveAt = this.time.now + 600;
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

  private spawnParryBurst(): void {
    for (let i = 0; i < 10; i += 1) {
      this.time.delayedCall(i * 42, () => {
        if (this.finished) {
          return;
        }
        pixelBurst(
          this,
          this.boss.x + Phaser.Math.Between(-78, 78),
          this.boss.y + Phaser.Math.Between(-94, 78),
          i % 2 === 0 ? COLORS.warning : COLORS.neon,
          5,
          1.1,
        );
      });
    }
  }

  private clearSpecialStage(fadeMs: number): void {
    const root = this.specialOverlay;
    this.specialOverlay = null;
    if (!root || !root.active) {
      return;
    }
    if (fadeMs <= 0) {
      root.destroy(true);
      return;
    }
    this.tweens.add({
      targets: root,
      alpha: 0,
      duration: fadeMs,
      ease: 'Sine.easeIn',
      onComplete: () => root.destroy(true),
    });
  }

  private clearBossProjectiles(): void {
    [...this.bossProjectiles.getChildren()].forEach((child) => {
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (bullet.active) {
        bullet.destroy();
      }
    });
  }

  private handlePhaseReached(phase: BossPhase): void {
    if (this.finished) {
      return;
    }
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.stopBossMotion();
    this.boss.setVelocity(0, 0);
    this.clearBossProjectiles();
    this.clearHazards();
    this.parryUsedThisPhase = false;
    this.boss.setInvulnerable(BOSS.phaseBannerMs + 250);
    this.nextAttackAt = this.time.now + 1700;
    this.nextSpecialAt = this.time.now + 1900;
    this.nextMoveAt = this.time.now + 2100;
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
    g.fillStyle(COLORS.coal, 0.93);
    g.fillRect(-420, -74, 840, 148);
    g.lineStyle(3, COLORS.warning, 0.82);
    g.strokeRect(-420, -74, 840, 148);
    g.fillStyle(COLORS.rust, 0.92);
    g.fillRect(-420, -74, 8, 148);
    const title = glitchText(this, 0, -26, `${STRINGS.boss.phaseBannerPrefix} ${phase.phase} ${STRINGS.boss.phaseBannerSuffix} · ${phase.label}`, {
      fontFamily: FONTS.display,
      fontSize: '28px',
      color: CSS.paper,
      fontStyle: 'bold',
    });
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
      y: 282,
      delay: BOSS.phaseBannerMs - 260,
      duration: 300,
      onComplete: () => root.destroy(true),
    });
    pixelBurst(this, this.boss.x, this.boss.y, COLORS.warning, 16, 1.5);
  }

  private handleBossDefeated(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.fightStarted = false;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.stopBossMotion();
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.clearBossProjectiles();
    this.clearHazards();
    this.clearSpecialStage(0);
    if (this.parryActive) {
      this.quizOverlay?.cancel();
      this.parryActive = false;
    }
    this.hud.setVisible(false);
    this.time.delayedCall(120, () => this.showVictorySequence());
  }

  private showVictorySequence(): void {
    audio.play('victory');
    this.cameras.main.shake(360, 0.018);
    this.cameras.main.flash(220, 255, 247, 228, false);
    this.hud.toast(STRINGS.act3.bossDefeated, 'neon');
    const winStamp = stamp(this, GAME_WIDTH / 2, 252, STRINGS.act3.bossDefeated, {
      color: COLORS.rust,
      fontSize: 42,
      angle: -0.06,
      alpha: 0.92,
    });
    winStamp.setScrollFactor(0);
    winStamp.setDepth(445);
    this.tweens.add({ targets: winStamp, scale: { from: 2.1, to: 1 }, duration: 260, ease: 'Back.easeOut' });
    const bubble = speechBubble(this, this.boss.x, this.boss.y - 96, BOSS_YAN.defeatLine, {
      maxWidth: 440,
      fontSize: 19,
      color: COLORS.warning,
      tail: 'center',
    });
    bubble.setDepth(170);
    bubble.setAlpha(0);
    this.tweens.add({ targets: bubble, alpha: 1, duration: 180, ease: 'Sine.easeOut' });
    this.speakYan('teacherClear', BOSS_YAN.defeatLine, COLORS.warning);
    this.tweens.add({
      targets: this.boss,
      angle: 80,
      y: this.boss.y + 62,
      alpha: 0.58,
      duration: 1400,
      ease: 'Cubic.easeIn',
    });
    for (let i = 0; i < 6; i += 1) {
      this.time.delayedCall(i * 160, () => {
        pixelBurst(
          this,
          this.boss.x + Phaser.Math.Between(-70, 70),
          this.boss.y + Phaser.Math.Between(-100, 70),
          i % 2 === 0 ? COLORS.warning : COLORS.neon,
          9,
          1.4,
        );
      });
    }
    this.time.delayedCall(2250, () => {
      if (bubble.active) {
        this.tweens.add({ targets: bubble, alpha: 0, duration: 240, onComplete: () => bubble.destroy(true) });
      }
      this.tweens.add({ targets: winStamp, alpha: 0, duration: 420, ease: 'Sine.easeOut' });
    });
    this.time.delayedCall(2700, () => this.finishRun(true));
  }

  private handleDeath(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.fightStarted = false;
    this.attackEpoch += 1;
    this.attackBusy = false;
    this.stopBossMotion();
    this.player.setControlEnabled(false);
    this.touch?.setEnabled(false);
    this.clearBossProjectiles();
    this.clearHazards();
    this.clearSpecialStage(0);
    if (this.parryActive) {
      this.quizOverlay?.cancel();
      this.parryActive = false;
    }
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
    this.run.hp = Math.max(0, this.player.getHp());
    this.meme.sync(this.run);
    this.run.cards = [...this.run.cards];
    const payload: ResultPayload = {
      act: 3,
      victory,
      timeMs: elapsedMs(this.run),
      stats: { ...this.run.stats },
      cards: [...this.run.cards],
      reason: victory ? STRINGS.act3.bossDefeatedSub : this.pendingReason,
    };
    audio.setMusic('result');
    this.cameras.main.fadeOut(300, 23, 19, 16);
    this.time.delayedCall(320, () => {
      this.scene.start('Result', { payload, record: true });
    });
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
      const bullet = child as Phaser.Physics.Arcade.Image;
      if (!bullet.active) {
        return;
      }
      const expire = Number(bullet.getData('expireAt') ?? 0);
      bullet.setAngle(bullet.angle + Number(bullet.getData('spin') ?? 2));
      if (time > expire || bullet.y > GAME_HEIGHT + 60) {
        bullet.destroy();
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

  private cleanupScene(): void {
    voice.stopAll();
    voice.setPresenter(null);
    if (this.cardsChangedHandler) {
      this.events.off('cards-changed', this.cardsChangedHandler);
      this.cardsChangedHandler = null;
    }
    this.clearSpecialStage(0);
    this.clearHazards();
    this.quizOverlay = null;
  }
}
