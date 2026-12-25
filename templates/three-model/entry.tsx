import {Composition, registerRoot} from 'remotion';
import {__PASCAL__} from './index';

const ProjectRoot = () => (
  <Composition
    id="__SLUG__"
    component={__PASCAL__}
    durationInFrames={__DURATION_FRAMES__}
    fps={__FPS__}
    width={__WIDTH__}
    height={__HEIGHT__}
  />
);

registerRoot(ProjectRoot);
