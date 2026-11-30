import Phaser from 'phaser';
import { COLORS, CSS, FONTS, TEX } from '../config/theme';
import type { Player } from './Player';

export type SchoolEnemyKind = 'prefect' | 'speaker';

export interface SchoolEnemyHost {
  getPlayer: () => Player;
  fireProjectile: (x: number, y: number) => void;
  onDefeated: (enemy: SchoolEnemy) => void;
  burstAt: (x: number, y: number, color: number, count: number) => void;
  taunt: (kind: SchoolEnemyKind, name: string, x: number, y: number) => boolean;
}

type PrefectState = 'patrol' | 'windup' | 'charge' | 'cooldown';

const PREFECT_HP = 44;
const SPEAKER_HP = 58;
const PREFECT_SPEED = 72;
const PREFECT_CHARGE_SPEED = 235;
const PREFECT_AGGRO_X = 320;
const SPEAKER_RANGE = 460;

export class SchoolEnemy extends Phaser.Physics.Arcade.Sprite {
  readonly kind: SchoolEnemyKind;
  private readonly host: SchoolEnemyHost;
  private readonly homeX: number;
  private readonly displayName: string;
  private maxHp: number;
  private hp: number;
  private alive = true;
  private direction: 1 | -1 = -1;
  private aiState: PrefectState = 'patrol';
  private stateUntil = 0;
  private nextAttackAt = 0;
  private nextPatrolFlipAt = 0;
  private readonly hpBar: Phaser.GameObjects.Graphics;
  private readonly label: Phaser.GameObjects.Text;
  private hpBarVisible = false;
  private hasTaunted = false;

  constructor(
    scene: Phaser.Scene,
    x: number,
    y: number,
    kind: SchoolEnemyKind,
    name: string,
    host: SchoolEnemyHost,
  ) {
    super(scene, x, y, kind === 'prefect' ? TEX.prefect : TEX.speaker);
    this.kind = kind;
    this.displayName = name;
    this.host = host;
    this.homeX = x;
    scene.add.existing(this);
    scene.physics.add.existing(this);
    this.setDepth(20);
    this.setCollideWorldBounds(true);
    const body = this.body as Phaser.Physics.Arcade.Body;
    if (kind === 'prefect') {
      this.maxHp = PREFECT_HP;
      body.setSize(34, 50);
      body.setOffset(10, 6);
      this.setFlipX(true);
    } else {
      this.maxHp = SPEAKER_HP;
      body.setSize(42, 36);
      body.setOffset(9, 12);
      body.setImmovable(true);
      body.setAllowGravity(false);
      this.setVelocity(0, 0);
      this.aiState = 'cooldown';
    }
    this.hp = this.maxHp;
    body.setMaxVelocity(600, 1200);
    this.hpBar = scene.add.graphics();
    this.hpBar.setDepth(28);
    this.hpBar.setVisible(false);
    this.label = scene.add.text(x, y - 54, this.displayName, {
      fontFamily: FONTS.mono,
      fontSize: '9px',
      color: CSS.paperDim,
    });
    this.label.setOrigin(0.5);
    this.label.setDepth(28);
    this.label.setVisible(false);
    this.once('destroy', () => {
      this.label.destroy();
    });
  }

  tick(time: number): void {
    if (!this.alive) {
      return;
    }
    const player = this.host.getPlayer();
    if (!player.active || player.isDead()) {
      if (this.kind === 'prefect') {
        this.setVelocityX(0);
      }
      this.drawHpBar();
      return;
    }
    if (this.kind === 'prefect') {
      this.tickPrefect(time, player);
    } else {
      this.tickSpeaker(time, player);
    }
    this.drawHpBar();
  }

  private tickPrefect(time: number, player: Player): void {
    const dx = player.x - this.x;
    const dy = Math.abs(player.y - this.y);
    const inRange = Math.abs(dx) < PREFECT_AGGRO_X && dy < 120;

    if (this.aiState === 'patrol') {
      if (inRange && time >= this.nextAttackAt) {
        this.aiState = 'windup';
        this.stateUntil = time + 260;
        this.setVelocityX(0);
        this.setFlipX(dx > 0);
        this.setTint(COLORS.warning);
        this.host.burstAt(this.x, this.y - 26, COLORS.warning, 2);
        this.tauntOnce();
        return;
      }
      if (time >= this.nextPatrolFlipAt || Math.abs(this.x - this.homeX) > 190) {
        this.nextPatrolFlipAt = time + Phaser.Math.Between(900, 1800);
        this.direction = this.x > this.homeX ? -1 : 1;
        if (Math.abs(this.x - this.homeX) > 190) {
          this.direction = this.x > this.homeX ? -1 : 1;
        }
      }
      this.setVelocityX(this.direction * PREFECT_SPEED);
      this.setFlipX(this.direction > 0);
      return;
    }

    if (this.aiState === 'windup') {
      if (time >= this.stateUntil) {
        this.aiState = 'charge';
        this.stateUntil = time + 520;
        const chargeDir = dx >= 0 ? 1 : -1;
        this.direction = chargeDir;
        this.setVelocityX(chargeDir * PREFECT_CHARGE_SPEED);
        this.clearTint();
      }
      return;
    }

    if (this.aiState === 'charge') {
      if (time >= this.stateUntil) {
        this.aiState = 'cooldown';
        this.stateUntil = time + Phaser.Math.Between(650, 1000);
        this.nextAttackAt = this.stateUntil;
        this.setVelocityX(0);
      }
      return;
    }

    this.setVelocityX(0);
    if (time >= this.stateUntil) {
      this.aiState = 'patrol';
    }
  }

  private tickSpeaker(time: number, player: Player): void {
    const dx = player.x - this.x;
    const dy = Math.abs(player.y - this.y);
    if (Math.abs(dx) > SPEAKER_RANGE || dy > 190) {
      return;
    }
    if (time < this.nextAttackAt) {
      return;
    }
    this.nextAttackAt = time + 1700;
    this.tauntOnce();
    const shots = 3;
    for (let i = 0; i < shots; i += 1) {
      this.scene.time.delayedCall(i * 150, () => {
        if (!this.active || !this.alive || this.kind !== 'speaker') {
          return;
        }
        const current = this.host.getPlayer();
        if (current.isDead()) {
          return;
        }
        this.host.fireProjectile(this.x + (current.x > this.x ? 26 : -26), this.y - 8);
        this.setTintFill(COLORS.warning);
        this.scene.time.delayedCall(70, () => {
          if (this.active && this.alive) {
            this.clearTint();
          }
        });
      });
    }
  }

  private tauntOnce(): void {
    if (this.hasTaunted) {
      return;
    }
    if (this.host.taunt(this.kind, this.displayName, this.x, this.y - 34)) {
      this.hasTaunted = true;
    }
  }

  takeHit(damage: number, fromX: number): void {
    if (!this.alive) {
      return;
    }
    this.hp -= damage;
    this.hpBarVisible = true;
    this.setTintFill(0xfff7e4);
    this.scene.time.delayedCall(60, () => {
      if (this.active && this.alive) {
        this.clearTint();
      }
    });
    if (this.kind === 'prefect') {
      this.setVelocityX(fromX < this.x ? 80 : -80);
      this.aiState = 'cooldown';
      this.stateUntil = this.scene.time.now + 260;
    }
    this.host.burstAt(this.x, this.y - 8, COLORS.warning, 5);
    if (this.hp <= 0) {
      this.die();
    }
  }

  private die(): void {
    this.alive = false;
    this.hpBar.destroy();
    (this.body as Phaser.Physics.Arcade.Body).enable = false;
    this.host.burstAt(this.x, this.y - 8, COLORS.rust, 10);
    this.scene.tweens.add({
      targets: this,
      angle: this.direction * 150,
      y: this.y + 16,
      alpha: 0,
      duration: 320,
      ease: 'Cubic.easeIn',
      onComplete: () => {
        this.host.onDefeated(this);
        this.destroy();
      },
    });
  }

  getContactDamage(): number {
    if (!this.alive) {
      return 0;
    }
    if (this.kind === 'prefect') {
      return this.aiState === 'charge' ? 14 : 8;
    }
    return 8;
  }

  isAlive(): boolean {
    return this.alive;
  }

  private drawHpBar(): void {
    if (!this.hpBarVisible || !this.alive) {
      this.hpBar.setVisible(false);
      this.label.setVisible(false);
      return;
    }
    const width = 40;
    this.hpBar.setVisible(true);
    this.label.setVisible(true);
    this.hpBar.setPosition(this.x - width / 2, this.y - 46);
    this.label.setPosition(this.x, this.y - 58);
    this.hpBar.clear();
    this.hpBar.fillStyle(COLORS.coal, 0.9);
    this.hpBar.fillRect(0, 0, width, 6);
    const ratio = Phaser.Math.Clamp(this.hp / this.maxHp, 0, 1);
    this.hpBar.fillStyle(ratio > 0.45 ? COLORS.warning : COLORS.rust, 1);
    this.hpBar.fillRect(1, 1, (width - 2) * ratio, 4);
  }
}
