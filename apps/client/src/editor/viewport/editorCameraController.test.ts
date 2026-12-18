import '@babylonjs/core/Culling/ray.js'
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js'
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js'
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js'
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js'
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js'
import { Scene } from '@babylonjs/core/scene.js'
import { describe, expect, it, vi } from 'vitest'
import { InteractionController } from '../interaction/interactionController.js'
import { EditorCameraController } from './editorCameraController.js'

class ResizableEngine extends NullEngine {
  width = 832
  height = 498
  scale = 1

  override getRenderWidth(): number {
    return this.width / this.scale
  }

  override getRenderHeight(): number {
    return this.height / this.scale
  }

  override getHardwareScalingLevel(): number {
    return this.scale
  }
}

describe('editor camera projection', () => {
  it.each([1, 0.5])(
    'projects to the model before the next frame after a resize (scale %s)',
    (scale) => {
      vi.stubGlobal('document', new EventTarget())
      const engine = new ResizableEngine()
      engine.scale = scale
      const scene = new Scene(engine)
      const camera = new FreeCamera('editor', new Vector3(0, 45, -55), scene)
      camera.setTarget(Vector3.Zero())
      const canvas = Object.assign(new EventTarget(), {
        getBoundingClientRect: () => ({ left: 264, top: 86 }),
      }) as unknown as HTMLCanvasElement
      const controller = new EditorCameraController({
        scene,
        camera,
        canvas,
        interaction: new InteractionController(),
        holding: () => false,
        wheelIsClaimed: () => false,
      })

      try {
        const model = CreateBox('model', { width: 2, height: 2, depth: 0.2 }, scene)
        model.position.set(12, 1.001, -26)
        const floor = CreateGround('floor', { width: 80, height: 80 }, scene)
        scene.render()

        const pickProjection = () => {
          const page = controller.worldToScreen(model.position)
          return scene.pick(...controller.toCanvasSpace(...page))?.pickedMesh
        }
        expect(pickProjection()).toBe(model)

        // The paint controls changed the drawing height, without another
        // frame yet. The old composite combined with the new buffer misses.
        engine.height -= 56
        const stale = Vector3.Project(
          model.position,
          Matrix.IdentityReadOnly,
          scene.getTransformMatrix(),
          camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()),
        )
        expect(scene.pick(stale.x * scale, stale.y * scale)?.pickedMesh).toBe(floor)
        expect(pickProjection()).toBe(model)
      } finally {
        controller.dispose()
        scene.dispose()
        engine.dispose()
        vi.unstubAllGlobals()
      }
    },
  )
})
